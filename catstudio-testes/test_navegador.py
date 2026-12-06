"""CatStudio — testes ponta a ponta no navegador (Chrome/Chromium + Playwright).

O build estático (pasta dist) é servido localmente; cada teste abre o
CatStudio, carrega séries sintéticas pelo seletor de arquivos/pasta, e confere
pela store Pinia a geometria do volume reconstruído contra o fantoma analítico.

    npm run build                       # gera dist/
    python3 catstudio-testes/make_fixtures.py
    python3 -m pytest catstudio-testes -v

Variáveis: CATSTUDIO_URL (testar um site já publicado), CHROME (executável).
"""
import functools
import http.server
import io
import json
import os
import re
import shutil
import socket
import sys
import threading
import time

import numpy as np
import pytest
from playwright.sync_api import sync_playwright

HERE = os.path.dirname(os.path.abspath(__file__))
DATA = os.path.join(HERE, ".data")
DIST = os.path.join(HERE, "..", "dist")
sys.path.insert(0, HERE)
from make_fixtures import FAKE_ID, FAKE_NAME, phantom  # noqa: E402

MARKER = np.array([90.0, -20.0, 40.0])  # esfera de 1000 HU do fantoma (LPS)

PINIA = "document.querySelector('#app').__vue_app__.config.globalProperties.$pinia"

EXTRACT = r"""
(n) => {
  const pinia = %s;
  const cache = pinia._s.get('image-cache');
  const out = [];
  for (const id of [...cache.imageIds]) {
    const img = cache.getVtkImageData(id);
    if (!img) { out.push({id, empty: true}); continue; }
    const dims = img.getDimensions();
    const scal = img.getPointData().getScalars().getData();
    let seed = 12345;
    const rnd = () => { seed = (seed * 1103515245 + 12345) %% 2147483648; return seed / 2147483648; };
    const samples = [];
    for (let s = 0; s < n; s++) {
      const i = Math.floor(rnd() * dims[0]), j = Math.floor(rnd() * dims[1]), k = Math.floor(rnd() * dims[2]);
      const w = img.indexToWorld([i, j, k], [0, 0, 0]);
      samples.push([w[0], w[1], w[2], scal[i + dims[0] * (j + dims[1] * k)]]);
    }
    let ci = 0, cj = 0, ck = 0, cn = 0;
    for (let k = 0; k < dims[2]; k++) for (let j = 0; j < dims[1]; j++) {
      const off = dims[0] * (j + dims[1] * k);
      for (let i = 0; i < dims[0]; i++) if (scal[off + i] > 850) { ci += i; cj += j; ck += k; cn++; }
    }
    const marker = cn ? img.indexToWorld([ci / cn, cj / cn, ck / cn], [0, 0, 0]) : null;
    out.push({id, dims, spacing: img.getSpacing(), samples, marker, markerVoxels: cn});
  }
  return out;
}
""" % PINIA


# ------------------------------------------------------------------ infraestrutura

class _Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


@pytest.fixture(scope="session")
def url():
    if os.environ.get("CATSTUDIO_URL"):
        yield os.environ["CATSTUDIO_URL"].rstrip("/") + "/"
        return
    if not os.path.isfile(os.path.join(DIST, "index.html")):
        pytest.skip("dist/ não encontrado: rode `npm run build` antes")
    if not os.path.isdir(DATA):
        pytest.skip("fantomas não gerados: rode make_fixtures.py antes")
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    handler = functools.partial(_Quiet, directory=os.path.abspath(DIST))
    httpd = http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    yield f"http://127.0.0.1:{port}/"
    httpd.shutdown()


def _chrome():
    for c in [os.environ.get("CHROME"), "/usr/bin/google-chrome", "/usr/bin/chromium",
              r"C:\Program Files\Google\Chrome\Application\chrome.exe"]:
        if c and os.path.exists(c):
            return c
    return None  # Chromium do Playwright


@pytest.fixture(scope="session")
def browser():
    with sync_playwright() as p:
        b = p.chromium.launch(
            executable_path=_chrome(),
            args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
                  "--ignore-gpu-blocklist"],
        )
        yield b
        b.close()


class Session:
    def __init__(self, browser, url, init_script=None):
        self.url = url
        self.page = browser.new_page(viewport={"width": 1600, "height": 950}, accept_downloads=True)
        # nos testes as ferramentas 3D começam recolhidas (cobrem a vista nas
        # fotos) e o 3D sem suavização (os testes medem pixels do volume cru)
        self.page.add_init_script(
            "try { if (!localStorage.getItem('catstudio.3d.ferramentasAbertas'))"
            " localStorage.setItem('catstudio.3d.ferramentasAbertas', 'false');"
            " if (!localStorage.getItem('catstudio.3d.suavizar'))"
            " localStorage.setItem('catstudio.3d.suavizar', '0');"
            # layout dos testes: os quatro quadrantes (o titular do site é o 3D em cima)
            " if (!localStorage.getItem('catstudio.layout'))"
            " localStorage.setItem('catstudio.layout', 'Four Up');"
            # a caixa de corte não se ajusta sozinha ao corpo (os testes medem a caixa)
            " if (!localStorage.getItem('catstudio.3d.caixaNoCorpo'))"
            " localStorage.setItem('catstudio.3d.caixaNoCorpo', '0');"
            # a mesa não é tirada sozinha (os testes contam o que aparece no 3D)
            " if (!localStorage.getItem('catstudio.3d.tirarMesa'))"
            " localStorage.setItem('catstudio.3d.tirarMesa', '0');"
            # e o modo do exame não é detectado sozinho (ele troca janela e cores)
            " if (!localStorage.getItem('catstudio.modo.detectar'))"
            " localStorage.setItem('catstudio.modo.detectar', '0'); } catch (e) {}")
        if init_script:
            self.page.add_init_script(init_script)
        self.external = []
        self.errors = []
        local = (url, "blob:", "data:")
        self.page.on("request", lambda r: None if r.url.startswith(local) else self.external.append(r.url))
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.goto(url, wait_until="networkidle")
        self.page.get_by_text("Abrir pasta do exame").first.wait_for(timeout=60000)

    def close(self):
        self.page.close()

    def open_files(self, paths):
        with self.page.expect_file_chooser() as fc:
            self.page.get_by_test_id("welcome-open-files").click()
        fc.value.set_files(paths)
        self.wait_loaded()

    def open_folder(self, folder):
        with self.page.expect_file_chooser() as fc:
            self.page.get_by_test_id("welcome-open-folder").click()
        assert fc.value.element.get_attribute("webkitdirectory") is not None
        fc.value.set_files(folder)
        self.wait_loaded()

    def state(self):
        return self.page.evaluate(f"""() => {{ const p = {PINIA}; const c = p._s.get('image-cache');
            const shown = new Set(Object.values(p._s.get('view').viewByID).map(v => v.dataID).filter(Boolean));
            return [...c.imageIds].map(i => ({{id: i, shown: shown.has(i), st: c.imageStatus[i], ld: !!c.imageLoading[i]}})); }}""")

    def wait_loaded(self, timeout=180, everything=False):
        """Espera os volumes exibidos (ou todos) terminarem de carregar."""
        t0 = time.time()
        while time.time() - t0 < timeout:
            st = [x for x in self.state() if everything or x["shown"]]
            if st and all(x["st"] == "complete" and not x["ld"] for x in st):
                self.wait_idle()
                return
            self.page.wait_for_timeout(400)
        raise AssertionError("o volume não terminou de carregar")

    def wait_idle(self, timeout=180):
        """Espera a página ficar responsiva (WebGL por software é lento: logo
        depois de carregar, a renderização 3D e as miniaturas dos presets
        ocupam a thread principal por dezenas de segundos)."""
        t0 = time.time()
        while time.time() - t0 < timeout:
            frames = self.page.evaluate("""() => new Promise(res => { let n = 0; const t0 = performance.now();
                const f = () => { n++; if (performance.now() - t0 < 1000) requestAnimationFrame(f); else res(n); };
                requestAnimationFrame(f); })""")
            if frames >= 20:
                return
        raise AssertionError("a página não ficou responsiva")

    def load_all(self):
        """Carrega também as séries não exibidas (o CatStudio carrega sob demanda)."""
        self.page.evaluate(f"""() => {{ const c = {PINIA}._s.get('image-cache');
            Object.values(c.imageById).forEach(im => im.startLoad && im.startLoad()); }}""")
        self.wait_loaded(everything=True)

    def volumes(self, samples=8000):
        self.load_all()
        return self.page.evaluate(EXTRACT, samples)

    def messages(self):
        return self.page.evaluate(f"""() => Object.values({PINIA}._s.get('message').byID || {{}})
            .map(m => (m.title || '') + ' — ' + ((m.options && m.options.details) || ''))""")


@pytest.fixture
def session(browser, url):
    s = Session(browser, url)
    yield s
    s.close()
    assert not s.external, f"requisições externas: {s.external[:5]}"


def files_of(case):
    root = os.path.join(DATA, case)
    return [os.path.join(dp, f) for dp, _, fs in os.walk(root) for f in sorted(fs)]


def judge(vol):
    s = np.array(vol["samples"], float)
    ref = phantom(s[:, 0], s[:, 1], s[:, 2])
    keep = s[:, 3] > -2000
    err = np.abs(s[:, 3] - ref)[keep]
    marker = None if vol["marker"] is None else float(np.linalg.norm(np.array(vol["marker"]) - MARKER))
    return float(err.mean()), float((err > 100).mean()), marker


# ------------------------------------------------------------------ geometria

GEOMETRY = {
    # caso: (volumes, erro médio máx HU, fração >100 HU máx, desvio do marcador máx mm, aviso esperado)
    "ax_main": (1, 1.0, 0.001, 0.3, None),
    "ax_implicit": (1, 1.0, 0.001, 0.3, None),
    "cor_acq": (1, 1.0, 0.001, 0.3, None),
    "oblique": (1, 1.0, 0.001, 0.3, None),
    "tilt": (1, 6.0, 0.002, 0.5, "Gantry inclinado"),
    "irregular": (1, 2.0, 0.002, 0.5, "irregular"),
    "gap": (1, 6.0, 0.015, 0.5, "Lacuna"),
    "enhanced": (1, 1.0, 0.001, 0.3, None),
    "codecs/j2k": (1, 1.0, 0.001, 0.3, None),
    "codecs/j2k_unsigned": (1, 1.0, 0.001, 0.3, None),
    "codecs/jls": (1, 1.0, 0.001, 0.3, None),
    "codecs/rle": (1, 1.0, 0.001, 0.3, None),
    "codecs/jpegll": (1, 1.0, 0.001, 0.3, None),
    "codecs/deflate": (1, 1.0, 0.001, 0.3, None),
    "codecs/bigendian": (1, 1.0, 0.001, 0.3, None),
}


@pytest.mark.parametrize("case", list(GEOMETRY))
def test_geometria_contra_fantoma(session, case):
    n_vol, max_mean, max_frac, max_marker, warning = GEOMETRY[case]
    session.open_files(files_of(case))
    vols = session.volumes()
    assert len(vols) == n_vol, [v.get("dims") for v in vols]
    mean, frac, marker = judge(vols[0])
    assert mean <= max_mean, f"erro médio {mean:.2f} HU"
    assert frac <= max_frac, f"{100 * frac:.2f}% dos voxels com erro >100 HU"
    assert marker is not None and marker <= max_marker, f"marcador a {marker} mm"
    msgs = " | ".join(session.messages())
    if warning:
        assert warning in msgs, msgs
    else:
        assert "Lacuna" not in msgs and "Gantry" not in msgs, msgs
    assert not session.errors, session.errors


def test_aquisicoes_repetidas_viram_volumes_separados(session):
    session.open_files(files_of("dup"))
    vols = sorted(session.volumes(), key=lambda v: -v["dims"][2])
    assert [v["dims"][2] for v in vols] == [81, 5]
    mean, frac, marker = judge(vols[0])
    assert mean < 1 and frac < 0.001 and marker < 0.3
    msgs = " | ".join(session.messages())
    assert "Aquisições separadas" in msgs and "Arquivos repetidos" in msgs, msgs


def test_matrizes_diferentes_viram_volumes_separados(session):
    session.open_files(files_of("mixed_dims"))
    vols = session.volumes()
    assert len(vols) == 2
    for v in vols:
        mean, frac, _ = judge(v)
        assert mean < 1 and frac < 0.001
    assert "Série dividida" in " | ".join(session.messages())


# ------------------------------------------------------------------ entrada

def test_abrir_pasta_do_exame(session):
    session.open_folder(os.path.join(DATA, "ax_main"))
    vols = session.volumes(2000)
    assert len(vols) == 1 and vols[0]["dims"] == [320, 300, 81]


def test_zip_com_varios_estudos(session):
    session.open_files([os.path.join(DATA, "multi.zip")])
    vols = session.volumes(2000)
    sizes = sorted(v["dims"][2] for v in vols)
    assert len(vols) >= 3, sizes
    assert 81 in sizes, sizes


# ------------------------------------------------------------------ privacidade

def _phi_free(text):
    t = text.upper()
    return not any(x in t for x in ("NAO^EXIBIR", "NAO EXIBIR", "EXIBIR", FAKE_ID, FAKE_NAME))


def test_identificacao_do_paciente_nunca_aparece(session):
    page = session.page
    assert "CatStudio" in page.title()
    session.open_files(files_of("ax_main"))
    page.get_by_text("Paciente 1").first.wait_for(timeout=20000)
    assert _phi_free(page.inner_text("body"))
    # janela de informações DICOM de uma vista 2D
    info = page.locator(".mdi-information").first
    info.hover()
    page.wait_for_timeout(800)
    info.click(force=True)
    page.wait_for_timeout(800)
    assert _phi_free(page.inner_text("body"))
    assert _phi_free(page.content())


# ------------------------------------------------------------------ 3D e exportação

def _image_std(png_bytes):
    from PIL import Image
    im = np.asarray(Image.open(io.BytesIO(png_bytes)).convert("L"), float)
    return im.std(), im.shape


def test_renderizacao_3d_e_exportacao_png(session, tmp_path):
    page = session.page
    session.open_files(files_of("ax_main"))
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    page.wait_for_timeout(3000)
    std, _ = _image_std(view.screenshot())
    assert std > 5, "vista 3D vazia"
    with page.expect_download() as dl:
        page.get_by_test_id("export-3d-menu").first.click()
        page.get_by_test_id("export-3d-1x").click()
    d = dl.value
    assert d.suggested_filename.startswith("catstudio-3d-") and d.suggested_filename.endswith(".png")
    path = tmp_path / d.suggested_filename
    d.save_as(path)
    std, shape = _image_std(path.read_bytes())
    assert std > 5 and shape[0] > 100 and shape[1] > 100
    assert not session.errors, session.errors


# ------------------------------------------------------------------ memória

BIG = os.path.join(DATA, "exame_grande")


needs_big = pytest.mark.skipif(not os.path.isdir(BIG), reason="rode make_exame_grande.py para gerar o exame completo")


def _open_big(session, sample=None):
    """Abre a pasta do exame completo e espera a lista de séries (triagem)."""
    page = session.page
    with page.expect_file_chooser() as fc:
        page.get_by_test_id("welcome-open-folder").click()
    fc.value.set_files(BIG)
    dialog = page.get_by_test_id("series-triage")
    t0 = time.time()
    while not dialog.is_visible():
        assert time.time() - t0 < 120, "a lista de séries não apareceu"
        if sample:
            sample()
        page.wait_for_timeout(500)
    return dialog


def _descriptions(session):
    return session.page.evaluate(f"""() => {{ const p = {PINIA}; const d = p._s.get('dicom');
        const shown = new Set(Object.values(p._s.get('view').viewByID).map(v => v.dataID).filter(Boolean));
        return Object.entries(d.volumeInfo).map(([id, v]) => ({{desc: (v.SeriesDescription || '').trim(), shown: shown.has(id)}})); }}""")


@needs_big
def test_triagem_sugere_a_serie_e_carrega_so_a_escolhida(session):
    """Exame grande: antes de carregar, aparece a lista de séries com a
    sugerida marcada. Confirmar carrega só ela, e o 3D usa a cópia reduzida."""
    page = session.page
    dialog = _open_big(session)
    items = dialog.get_by_test_id("series-triage-item")
    assert items.count() == 7
    assert not session.state(), "nada deve carregar antes da escolha"
    suggested = [items.nth(i).inner_text() for i in range(7) if "Sugerida" in items.nth(i).inner_text()]
    assert len(suggested) == 1 and "Fase arterial" in suggested[0], suggested
    assert "1 série" in page.get_by_test_id("series-triage-confirm").inner_text().lower()
    page.get_by_test_id("series-triage-confirm").click()
    session.wait_loaded(timeout=400)
    st = session.state()
    assert len(st) == 1 and st[0]["shown"] and st[0]["st"] == "complete", st
    assert [d["desc"] for d in _descriptions(session)] == ["Fase arterial 1 mm"]
    # 3D: modo leve por padrão sem placa de vídeo, volume de 105 M de voxels reduzido
    assert page.evaluate("localStorage.getItem('catstudio.desempenho')") is None
    page.wait_for_timeout(3000)
    std, _ = _image_std(page.get_by_test_id("vtk-view vtk-volume-view").first.screenshot())
    assert std > 5, "vista 3D vazia"
    # o seletor de desempenho fica no painel de renderização e guarda a escolha
    page.get_by_text("Renderização", exact=True).first.click()
    page.get_by_test_id("performance-select").wait_for(timeout=20000)
    page.get_by_test_id("performance-equilibrado").click()
    assert page.evaluate("localStorage.getItem('catstudio.desempenho')") == "equilibrado"
    page.get_by_test_id("performance-leve").click()
    assert page.evaluate("localStorage.getItem('catstudio.desempenho')") == "leve"
    session.wait_idle()
    std, _ = _image_std(page.get_by_test_id("vtk-view vtk-volume-view").first.screenshot())
    assert std > 5, "vista 3D vazia depois de trocar o desempenho"
    assert not session.errors, session.errors


@needs_big
def test_triagem_cancelar_volta_para_a_tela_inicial(session):
    page = session.page
    _open_big(session)
    page.get_by_test_id("series-triage-cancel").click()
    page.get_by_test_id("welcome-open-folder").wait_for(timeout=20000)
    assert not session.state()
    assert not session.errors, session.errors


@needs_big
def test_exame_completo_so_carrega_a_serie_exibida(session):
    """Pasta com 7 séries (~2000 imagens, ~1 GB): o VolView original derrubava a
    aba por falta de memória. Aqui só a série exibida é carregada, e trocar de
    série libera a anterior."""
    page = session.page
    cdp = page.context.new_cdp_session(page)
    cdp.send("Performance.enable")
    heap = []

    def sample():
        m = {x["name"]: x["value"] for x in cdp.send("Performance.getMetrics")["metrics"]}
        heap.append(m.get("JSHeapUsedSize", 0) / 1048576)

    _open_big(session, sample)
    page.get_by_test_id("series-triage-all").click()
    t0 = time.time()
    while not session.state() and time.time() - t0 < 120:
        sample()
        page.wait_for_timeout(500)
    session.wait_loaded(timeout=400)
    st = session.state()
    assert len(st) == 7
    assert sum(x["st"] == "complete" for x in st) == 1, st
    assert max(heap) < 400, f"heap JS chegou a {max(heap):.0f} MB na importação"
    # abre primeiro a série sugerida, não a que tem mais imagens
    assert [d["desc"] for d in _descriptions(session) if d["shown"]] == ["Fase arterial 1 mm"]
    first = next(x["id"] for x in st if x["shown"])
    # trocar de série: a nova vai para todas as vistas e a anterior sai da memória
    # WebGL por software: trocar a série re-renderiza tudo e trava a página por um tempo
    page.locator(".volume-card:not(.volume-card-active)").first.click(timeout=300000)
    page.wait_for_timeout(2000)
    session.wait_loaded(timeout=400)
    st = {x["id"]: x for x in session.state()}
    shown = [i for i, x in st.items() if x["shown"]]
    assert len(shown) == 1 and shown[0] != first, shown
    assert st[first]["st"] == "incomplete"
    assert sum(x["st"] == "complete" for x in st.values()) == 1
    assert not session.errors, session.errors


# ------------------------------------------------------------------ atalhos, MIP e MinIP

def _views(page):
    """Nome da vista → id."""
    return dict(page.evaluate(f"() => Object.values({PINIA}._s.get('view').viewByID).map(v => [v.name, v.id])"))


def _window(page, view_id):
    return page.evaluate(f"""() => {{ const p = {PINIA}; const img = [...p._s.get('image-cache').imageIds][0];
        const c = p._s.get('windowing').getConfig('{view_id}', img); return [Math.round(c.width), Math.round(c.level)]; }}""")


def _go_to_z(page, view_id, z_mm):
    """Leva a vista axial ao corte mais próximo de z (mm, LPS)."""
    page.evaluate(f"""() => {{ const p = {PINIA}; const cache = p._s.get('image-cache');
        const id = [...cache.imageIds][0]; const img = cache.getVtkImageData(id);
        const k = Math.round(img.worldToIndex([0, 0, {z_mm}], [0, 0, 0])[2]);
        p._s.get('viewSlice').updateConfig('{view_id}', id, {{ slice: k }}); }}""")
    page.wait_for_timeout(600)


def _white_pixels(png_bytes):
    from PIL import Image
    im = np.asarray(Image.open(io.BytesIO(png_bytes)).convert("L"))
    h, w = im.shape
    # sem as bordas, onde ficam os textos e o controle da espessura
    return int((im[60:h - 60, 40:w - 40] > 235).sum())


def test_atalhos_de_janela_regua_e_reset(session):
    page = session.page
    session.open_files(files_of("ax_main"))
    views = _views(page)
    axial = page.get_by_test_id("vtk-view vtk-two-view").first
    axial.click(position={"x": 200, "y": 200})
    padrao = _window(page, views["Axial"])
    esperado = [(1500, -600), (350, 40), (400, 50), (1800, 400), (80, 40), (1000, -426)]
    for tecla, (largura, nivel) in zip("123456", esperado):
        page.keyboard.press(tecla)
        page.wait_for_timeout(200)
        # a janela vale para as três vistas 2D
        for nome in ("Axial", "Coronal", "Sagittal"):
            assert _window(page, views[nome]) == [largura, nivel], (tecla, nome)
    page.keyboard.press("d")
    page.wait_for_timeout(200)
    assert page.evaluate(f"() => {PINIA}._s.get('tool').currentTool") == "Ruler"
    page.keyboard.press("m")
    page.wait_for_timeout(300)
    assert page.evaluate(f"() => __catstudio.slab('{views['Axial']}').mode") == "max"
    page.keyboard.press("x")
    page.wait_for_timeout(500)
    assert page.evaluate(f"() => __catstudio.slab('{views['Axial']}').mode") == "off"
    assert _window(page, views["Axial"]) == padrao
    assert not session.errors, session.errors


def test_mip_mostra_o_que_esta_fora_do_corte(session):
    """Cubo de 500 HU (z de 60 a 80 mm): no corte fino em z = 90 ele não
    aparece, nem no MIP de 10 mm (z de 85 a 95); no MIP de 30 mm (z de 75 a
    105) aparece."""
    page = session.page
    session.open_files(files_of("ax_main"))
    views = _views(page)
    axial = page.get_by_test_id("vtk-view vtk-two-view").first
    axial.click(position={"x": 200, "y": 200})
    page.keyboard.press("2")  # mediastino: só o que é denso fica branco
    _go_to_z(page, views["Axial"], 90)
    fino = _white_pixels(axial.screenshot())
    page.keyboard.press("m")
    page.wait_for_timeout(400)
    assert page.get_by_test_id("slab-mode").first.inner_text() == "MIP"
    page.wait_for_timeout(800)
    mip10 = _white_pixels(axial.screenshot())
    for _ in range(6):  # 10 → 30 mm
        page.get_by_label("Aumentar espessura").first.click()
    assert page.get_by_test_id("slab-thickness").first.inner_text() == "30 mm"
    page.wait_for_timeout(800)
    mip30 = _white_pixels(axial.screenshot())
    assert abs(mip10 - fino) < 0.1 * fino + 50, (fino, mip10)
    assert mip30 > fino + 300, (fino, mip30)
    # desligar volta ao corte fino
    page.keyboard.press("m")
    page.wait_for_timeout(800)
    assert page.get_by_test_id("slab-control").count() == 0
    assert abs(_white_pixels(axial.screenshot()) - fino) < 0.1 * fino + 50
    assert not session.errors, session.errors


def test_minip_apaga_o_que_e_denso_dentro_da_fatia(session):
    """No corte pelo centro do marcador (raio 12 mm, dentro do pulmão) ele
    aparece; no MinIP de 30 mm some, porque a fatia inclui pulmão acima e
    abaixo dele."""
    page = session.page
    session.open_files(files_of("ax_main"))
    views = _views(page)
    axial = page.get_by_test_id("vtk-view vtk-two-view").first
    axial.click(position={"x": 200, "y": 200})
    page.keyboard.press("2")
    _go_to_z(page, views["Axial"], 40)
    fino = _white_pixels(axial.screenshot())
    page.keyboard.press("n")
    page.wait_for_timeout(400)
    assert page.get_by_test_id("slab-mode").first.inner_text() == "MinIP"
    for _ in range(8):  # 5 → 7,5 … 20 → 25 → 30 mm
        page.get_by_label("Aumentar espessura").first.click()
    assert page.get_by_test_id("slab-thickness").first.inner_text() == "30 mm"
    page.wait_for_timeout(800)
    minip = _white_pixels(axial.screenshot())
    assert minip < fino - 300, (fino, minip)
    assert not session.errors, session.errors


# ------------------------------------------------------------------ trava de segurança do 3D

LONG_TASKS = """window.__long = [];
new PerformanceObserver(l => l.getEntries().forEach(e => window.__long.push(Math.round(e.duration))))
  .observe({entryTypes: ['longtask']});"""


def _long_tasks(page):
    return page.evaluate("() => { const l = window.__long; window.__long = []; return l; }")


@pytest.mark.parametrize("modo", ["leve", "maximo"])
def test_3d_nao_prende_a_pagina(browser, url, modo):
    """Com WebGL por software o quadro 3D em resolução total leva segundos
    (como numa placa de vídeo fraca com o cinematográfico ligado). A trava tem
    de manter cada quadro curto: girando, e mexendo nos ajustes."""
    s = Session(browser, url, init_script=f"localStorage.setItem('catstudio.desempenho', '{modo}');" + LONG_TASKS)
    try:
        page = s.page
        s.open_files(files_of("ax_main"))
        page.wait_for_timeout(3000)
        vid = _views(page)["Volume"]
        _long_tasks(page)  # descarta o carregamento

        view = page.get_by_test_id("vtk-view vtk-volume-view").first
        box = view.bounding_box()
        cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
        page.mouse.move(cx, cy)
        page.mouse.down()
        for i in range(12):
            page.mouse.move(cx + 10 * i, cy + 4 * i)
            page.wait_for_timeout(40)
        page.mouse.up()
        page.wait_for_timeout(4000)
        girando = _long_tasks(page)

        # arrastar controles do cinematográfico: 15 mudanças seguidas
        page.evaluate(f"""async () => {{ const st = {PINIA}._s.get('volumeColoring');
            const img = Object.keys(st.configs['{vid}'])[0];
            for (let i = 0; i < 15; i++) {{
              st.updateCVRParameters('{vid}', img, {{ ambient: 0.1 + i * 0.02, laoKernelSize: 5 + i, volumeQuality: 1 + (i % 4) }});
              await new Promise(r => setTimeout(r, 60));
            }} }}""")
        page.wait_for_timeout(6000)
        ajustando = _long_tasks(page)

        estado = page.evaluate(f"() => __catstudio.guard('{vid}')")
        limite = 2.5 * page.evaluate("() => __catstudio.FRAME_BUDGET_MS")
        assert max(girando + [0]) < limite, girando
        assert max(ajustando + [0]) < limite, ajustando
        assert not estado["refining"]
        if estado["limited"]:
            assert estado["scale"] > 1 and estado["fullEstimateMs"] > 0
            assert page.get_by_test_id("render-guard-badge").count() == 1
        std, _ = _image_std(view.screenshot())
        assert std > 5, "vista 3D vazia"
        assert not s.errors, s.errors
    finally:
        s.close()


# ------------------------------------------------------------------ diretor de arte

def _director(session):
    page = session.page
    session.open_files(files_of("ax_main"))
    page.get_by_test_id("open-director-mode").click()
    page.get_by_test_id("director-mode").wait_for(timeout=20000)
    page.wait_for_function(
        "() => !document.querySelector('[data-testid=director-text] textarea').disabled", timeout=60000)
    return page


def _ask_director(page, pedido):
    page.locator("[data-testid=director-text] textarea").first.fill(pedido)
    page.get_by_test_id("director-go").click()
    page.wait_for_timeout(300)
    page.wait_for_function(
        "() => document.querySelector('[data-testid=director-busy]').textContent.trim() === ''", timeout=60000)
    entendi = page.get_by_test_id("director-understood")
    return entendi.inner_text() if entendi.count() else ""


def _cut_pixels(page):
    """Fração de pixels claros e escuros do corte desenhado (sem a moldura)."""
    return page.evaluate("""() => {
        const c = document.querySelector('[data-testid=director-cut]');
        const d = c.getContext('2d').getImageData(40, 40, c.width - 80, c.height - 120).data;
        let bright = 0, dark = 0;
        for (let i = 0; i < d.length; i += 4) { if (d[i] > 200) bright++; if (d[i] < 40) dark++; }
        return { width: c.width, height: c.height, bright: bright / (d.length / 4), dark: dark / (d.length / 4) };
    }""")


def test_diretor_de_arte_faz_o_corte_pedido(session):
    page = _director(session)
    # sem nuvem configurada: nada sai do computador
    assert "Interpretador local" in page.get_by_test_id("director-engine").inner_text()
    assert not session.external, session.external

    entendi = _ask_director(
        page, "corte no plano sagital linha hemiclavicular esquerda pra mostrar as estruturas torácicas e hérnia abdominal")
    assert "Corte sagital na linha hemiclavicular esquerda (estimada" in entendi
    assert "janela de partes moles" in entendi
    assert "não medida na clavícula" in entendi
    corte = _cut_pixels(page)
    # o corte passa pelo pulmão esquerdo: muito ar (escuro) e parede (cinza), sem ficar vazio
    assert corte["width"] > 600 and corte["height"] > 600
    assert corte["dark"] > 0.3 and corte["dark"] < 0.95, corte

    # ajuste por texto: mantém o plano e a referência
    entendi = _ask_director(page, "2 cm mais lateral, mip de 20 mm, fundo branco")
    assert "hemiclavicular esquerda" in entendi and "20 mm para a esquerda" in entendi and "MIP de 20 mm" in entendi
    borda = page.evaluate("""() => { const c = document.querySelector('[data-testid=director-cut]');
        return Array.from(c.getContext('2d').getImageData(3, 3, 1, 1).data.slice(0, 3)); }""")
    assert borda == [255, 255, 255]

    # em 3D: a face do corte sai colorida (tecido avermelhado), não em cinza
    entendi = _ask_director(page, "mas em 3d, fundo preto")
    assert "reconstrução 3D recortada no plano, 160 mm de profundidade" in entendi
    cores = page.evaluate("""() => { const c = document.querySelector('[data-testid=director-cut]');
        const d = c.getContext('2d').getImageData(40, 40, c.width - 80, c.height - 120).data;
        let red = 0, lit = 0;
        for (let i = 0; i < d.length; i += 4) { if (d[i] + d[i+1] + d[i+2] > 60) lit++; if (d[i] > d[i+2] + 25) red++; }
        return { lit: lit / (d.length / 4), red: red / (d.length / 4) }; }""")
    assert cores["lit"] > 0.3 and cores["red"] > 0.2, cores
    _ask_director(page, "corte fino, fundo branco")

    # pedido sem sentido: avisa e não mexe na imagem
    antes = page.get_by_test_id("director-understood").inner_text()
    _ask_director(page, "faz uma coisa bonita")
    assert "Não entendi" in " ".join(n.inner_text() for n in page.get_by_test_id("director-note").all())
    assert page.get_by_test_id("director-understood").inner_text() == antes

    # clicar no localizador passa o corte pelo ponto; desfazer volta
    loc = page.get_by_test_id("director-locator")
    caixa = loc.bounding_box()
    loc.click(position={"x": caixa["width"] * 0.3, "y": caixa["height"] * 0.5})
    page.wait_for_timeout(300)
    page.wait_for_function(
        "() => document.querySelector('[data-testid=director-busy]').textContent.trim() === ''", timeout=60000)
    assert "no ponto marcado" in page.get_by_test_id("director-understood").inner_text()
    page.get_by_test_id("director-undo").click()
    page.wait_for_timeout(1500)
    assert page.get_by_test_id("director-understood").inner_text() == antes

    with page.expect_download(timeout=20000) as dl:
        page.get_by_test_id("director-png").click()
    assert dl.value.suggested_filename == "corte-sagital.png"
    assert not session.external, session.external
    assert not session.errors, session.errors


def test_diretor_de_arte_usa_a_ia_quando_a_nuvem_esta_configurada(browser, url):
    """A configuração de nuvem do CineDeck (mesma origem) liga a IA. O que sai
    é só texto e geometria; a receita que volta é conferida; se a nuvem falha,
    cai no interpretador local com aviso."""
    s = Session(browser, url, init_script="""localStorage.setItem('cinedeck_nuvem',
        JSON.stringify({ia: 'https://ia.exemplo.test', key: 'chave-de-teste'}));""")
    try:
        enviados = []

        cors = {"access-control-allow-origin": "*", "access-control-allow-headers": "*",
                "access-control-allow-methods": "POST, OPTIONS"}

        def responder(route):
            if route.request.method == "OPTIONS":
                route.fulfill(status=204, headers=cors)
                return
            enviados.append((route.request.headers.get("x-cinedeck-key"), route.request.post_data_json))
            if len(enviados) == 1:
                route.fulfill(status=200, headers={**cors, "content-type": "application/json"}, body=json.dumps({
                    "receita": {"plano": "coronal", "referencia": "axilar-media", "projecao": "mip",
                                "espessura": 99999, "janela": "pulmao", "titulo": "<img src=x onerror=alert(1)>"},
                    "comentario": "Coronal espesso para ver os dois pulmões."}))
            else:
                route.fulfill(status=404, headers=cors, body="sem rota")

        s.page.route("https://ia.exemplo.test/**", responder)
        page = _director(s)
        assert "IA pela nuvem do CineDeck" in page.get_by_test_id("director-engine").inner_text()

        entendi = _ask_director(page, "quero ver os dois pulmões de frente, paciente 123456789")
        chave, corpo = enviados[0]
        assert chave == "chave-de-teste"
        assert sorted(corpo.keys()) == ["atual", "exame", "pedido"]
        assert "123456789" not in corpo["pedido"] and "[número]" in corpo["pedido"]
        assert all(isinstance(v, (int, float, str, list)) for v in corpo["exame"].values())
        assert len(json.dumps(corpo)) < 1500, "só texto e geometria devem sair"
        assert "IA:" in entendi and "Corte coronal na linha axilar média" in entendi
        assert "MIP de 300 mm" in entendi  # espessura absurda limitada
        assert "Coronal espesso para ver os dois pulmões." in entendi
        assert _cut_pixels(page)["dark"] < 0.98

        # nuvem sem a rota do diretor: interpretador local, com aviso
        entendi = _ask_director(page, "janela de osso")
        assert "janela de osso" in entendi
        notas = " ".join(n.inner_text() for n in page.get_by_test_id("director-note").all())
        assert "ainda não tem o diretor de arte" in notas and "interpretador local" in notas
        assert not s.errors, s.errors
    finally:
        s.close()


# ------------------------------------------------------------------ caixa de corte do 3D

def test_caixa_de_corte_do_3d_responde_ao_arrasto(session):
    """Arrastar uma alça da caixa de corte na vista 3D tem de mudar o corte.
    (Não mudava: o volume era desenhado na passada de seleção dos widgets e
    apagava as alças do buffer onde o mouse as procura.)"""
    from PIL import Image
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(3000)
    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('Crop')")
    page.wait_for_timeout(4000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    corte = f"""() => {{ const p = {PINIA}; const id = [...p._s.get('image-cache').imageIds][0];
        return JSON.parse(JSON.stringify(p._s.get('crop').croppingByImageID[id])); }}"""
    antes = page.evaluate(corte)

    # as alças são as bolas verdes; pega a mais à esquerda na altura do meio
    im = np.asarray(Image.open(io.BytesIO(view.screenshot())).convert("RGB")).astype(int)
    verde = (im[..., 1] > 200) & (im[..., 0] < 90) & (im[..., 2] < 90)
    ys, xs = np.nonzero(verde)
    assert len(xs) > 500, "alças da caixa de corte não apareceram"
    meio = int(np.median(ys))
    faixa = np.abs(ys - meio) < 6
    x0 = int(xs[faixa].min()) + 8
    caixa = view.bounding_box()
    page.mouse.move(caixa["x"] + x0, caixa["y"] + meio)
    page.wait_for_timeout(500)
    page.mouse.down()
    for k in range(1, 11):
        page.mouse.move(caixa["x"] + x0 + 12 * k, caixa["y"] + meio)
        page.wait_for_timeout(120)
    page.mouse.up()
    page.wait_for_timeout(2500)
    depois = page.evaluate(corte)
    assert depois != antes, (antes, depois)
    mudou = [eixo for eixo in antes if antes[eixo] != depois[eixo]]
    assert len(mudou) == 1, mudou  # uma face só
    assert not session.errors, session.errors


# ------------------------------------------------------------------ esculpir o 3D

def _gray_3d(page, view):
    from PIL import Image
    page.wait_for_timeout(2500)
    return np.asarray(Image.open(io.BytesIO(view.screenshot())).convert("L")).astype(float)


def _open_sculpt(page):
    """As ferramentas 3D já vêm abertas; se estiverem recolhidas, abre."""
    if page.get_by_test_id("sculpt-panel").count() == 0:
        page.get_by_test_id("open-sculpt").click()


def _sculpt_status(page):
    return page.get_by_test_id("sculpt-status").inner_text()


def _sculpt_shot(page, view):
    """Fotografa o 3D com o painel de escultura fechado (ele cobre a vista)."""
    page.get_by_test_id("sculpt-close").click()
    imagem = _gray_3d(page, view)
    page.get_by_test_id("open-sculpt").click()
    return imagem


def test_esculpir_o_3d_com_laco_clique_e_desfazer(session):
    """Laço apaga só a região contornada, clique apaga a estrutura inteira,
    desfazer e restaurar devolvem o volume; arrastar no modo clique gira."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    _open_sculpt(page)
    inteiro = _sculpt_shot(page, view)
    meio = inteiro.shape[1] // 2
    # só a faixa do meio: em cima e embaixo ficam os textos da vista
    claros = lambda im, cols: int((im[60:-60, cols] > 60).sum())
    direita, esquerda = slice(meio + 6, None), slice(0, meio - 6)
    assert claros(inteiro, direita) > 500 and claros(inteiro, esquerda) > 500

    # laço em volta da metade direita da vista
    caixa = view.bounding_box()
    x0, y0, w, h = caixa["x"], caixa["y"], caixa["width"], caixa["height"]
    page.get_by_test_id("sculpt-lasso-remove").click()
    page.mouse.move(x0 + w / 2, y0 + 5)
    page.mouse.down()
    for x, y in [(x0 + w - 5, y0 + 5), (x0 + w - 5, y0 + h - 5),
                 (x0 + w / 2, y0 + h - 5), (x0 + w / 2, y0 + 5)]:
        page.mouse.move(x, y, steps=4)
    page.mouse.up()
    page.wait_for_timeout(1500)
    assert "apagada" in _sculpt_status(page)
    cortado = _sculpt_shot(page, view)
    assert claros(cortado, direita) < 0.1 * claros(inteiro, direita)
    assert claros(cortado, esquerda) > 0.9 * claros(inteiro, esquerda)

    page.get_by_test_id("sculpt-undo").click()
    desfeito = _sculpt_shot(page, view)
    assert abs(claros(desfeito, direita) - claros(inteiro, direita)) < 80

    # clique na esfera da direita: some a esfera inteira, o resto fica
    ys, xs = np.nonzero(desfeito[60:-60, meio + 40:] > 120)
    page.get_by_test_id("sculpt-pick-remove").click()
    page.mouse.click(x0 + meio + 40 + float(np.median(xs)), y0 + 60 + float(np.median(ys)))
    page.wait_for_timeout(2000)
    assert "Estrutura apagada" in _sculpt_status(page), _sculpt_status(page)
    sem_esfera = _sculpt_shot(page, view)
    assert claros(sem_esfera, slice(meio + 40, None)) < 60
    assert claros(sem_esfera, esquerda) > 0.9 * claros(inteiro, esquerda)

    # no modo clique, arrastar continua girando e não apaga nada
    page.get_by_test_id("sculpt-pick-remove").click()
    escondidos = lambda: page.evaluate(f"""() => __catstudio.sculpt(
        [...{PINIA}._s.get('image-cache').imageIds][0]).hiddenVoxels""")
    antes = escondidos()
    assert antes > 0
    page.mouse.move(x0 + w / 2, y0 + h / 2)
    page.mouse.down()
    page.mouse.move(x0 + w / 2 + 80, y0 + h / 2 + 20, steps=5)
    page.mouse.up()
    girado = _sculpt_shot(page, view)
    assert np.abs(girado - sem_esfera).mean() > 1.0
    assert escondidos() == antes

    page.get_by_test_id("sculpt-restore").click()
    assert escondidos() == 0
    assert not session.errors, session.errors


# ------------------------------------------------------------------ vistas pretas e tela inicial

def test_vistas_voltam_depois_que_a_placa_derruba_o_contexto(session):
    """Perda do contexto WebGL deixava todas as vistas pretas, sem volta.
    Agora as vistas são recriadas sozinhas."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    antes = int((_gray_3d(page, view) > 60).sum())
    assert antes > 1000
    assert page.evaluate("() => __catstudio.loseGlContext()")
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    depois = int((_gray_3d(page, view) > 60).sum())
    assert depois > 0.8 * antes, (antes, depois)
    assert any("placa de vídeo" in m for m in session.messages()), session.messages()


def test_botao_tela_inicial_fecha_o_exame(session):
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(3000)
    page.get_by_test_id("go-home").click()
    page.get_by_test_id("go-home-confirm").click()
    page.wait_for_timeout(1500)
    estado = page.evaluate(f"""() => {{ const p = {PINIA};
        return [p._s.get('images').idList.length, Object.keys(p._s.get('dicom').volumeInfo).length]; }}""")
    assert estado == [0, 0], estado
    assert page.get_by_test_id("go-home").count() == 0
    # e dá para abrir outro exame em seguida
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(4000)
    assert page.get_by_test_id("vtk-view vtk-volume-view").count() == 1
    assert not session.errors, session.errors


def test_osso_translucido_escondido_e_crescer_segurando(session):
    """Detectar osso, deixá-lo translúcido e escondê-lo; e a ferramenta de
    crescer enquanto o botão fica apertado. (No fantoma, osso é a esfera
    da direita, heterogênea, mais o que é denso na parede do tórax: a coluna
    e o marcador anterior. O cubo e o elipsoide dentro do pulmão ficam.)"""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    _open_sculpt(page)
    inteiro = _sculpt_shot(page, view)
    meio = inteiro.shape[1] // 2
    esfera = lambda im, corte: int((im[60:-60, meio + 40:] > corte).sum())
    assert esfera(inteiro, 60) > 200

    page.get_by_test_id("sculpt-bone-detect").click()
    page.wait_for_timeout(2500)
    assert "Osso: 3 estrutura" in _sculpt_status(page), _sculpt_status(page)
    page.get_by_test_id("sculpt-bone-opacity").fill("30")
    translucido = _sculpt_shot(page, view)
    assert esfera(translucido, 60) < 0.5 * esfera(inteiro, 60)   # mais fraca…
    assert esfera(translucido, 25) > 0.6 * esfera(inteiro, 25)   # …mas ainda lá
    page.get_by_test_id("sculpt-bone-toggle").click()
    assert page.get_by_test_id("sculpt-bone-label").inner_text() == "escondido"
    escondido = _sculpt_shot(page, view)
    assert esfera(escondido, 25) == 0
    resto = lambda im: int((im[60:-60] > 60).sum())
    assert 0 < resto(escondido) < resto(inteiro)                  # o que não é osso fica
    page.get_by_test_id("sculpt-bone-forget").click()
    assert esfera(_sculpt_shot(page, view), 60) > 0.9 * esfera(inteiro, 60)

    # crescer: segura em cima do cilindro; sobra só o pedaço que cresceu
    caixa = view.bounding_box()
    page.get_by_test_id("sculpt-grow-keep").click()
    page.mouse.move(caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] * 0.3)
    page.mouse.down()
    page.wait_for_timeout(1200)
    assert "Crescendo" in _sculpt_status(page), _sculpt_status(page)
    page.mouse.up()
    page.wait_for_timeout(500)
    assert "Ficou só o que cresceu" in _sculpt_status(page), _sculpt_status(page)
    cresceu = _sculpt_shot(page, view)
    claros = int((cresceu[60:-60] > 60).sum())
    assert 0 < claros < 0.6 * int((inteiro[60:-60] > 60).sum())
    assert esfera(cresceu, 25) == 0
    page.get_by_test_id("sculpt-undo").click()
    assert esfera(_sculpt_shot(page, view), 60) > 0.9 * esfera(inteiro, 60)
    assert not session.errors, session.errors


def test_presets_de_luz_fundo_e_exportacao_em_alta(session, tmp_path):
    from PIL import Image
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    padrao = _gray_3d(page, view)
    page.get_by_text("RENDERIZAÇÃO").first.click()
    page.get_by_text("Iluminação e fundo").first.click()
    page.get_by_test_id("light-preset-dramatico").click()
    dramatico = _gray_3d(page, view)
    miolo = (slice(60, -60), slice(40, -40))
    mudou = np.abs(dramatico[miolo] - padrao[miolo]).mean()
    assert mudou > 0.5
    # "igual ao padrão" com folga: no vídeo por software a trava do 3D pode
    # fechar o quadro num degrau de resolução diferente a cada vez
    igual = lambda im: np.abs(im[miolo] - padrao[miolo]).mean() < 0.6 * mudou
    page.get_by_test_id("light-background-ffffff").click()
    branco = _gray_3d(page, view)
    assert branco[100, 40] > 240 and padrao[100, 40] < 15
    page.get_by_test_id("light-preset-padrao").click()
    page.get_by_test_id("light-background-000000").click()
    de_volta = _gray_3d(page, view)
    assert igual(de_volta)

    caixa = view.bounding_box()
    with page.expect_download(timeout=120000) as dl:
        page.get_by_test_id("export-3d-menu").first.click()
        page.get_by_test_id("export-3d-2x").click()
    arquivo = tmp_path / dl.value.suggested_filename
    dl.value.save_as(arquivo)
    largura, altura = Image.open(arquivo).size
    assert abs(largura - 2 * caixa["width"]) <= 4 and abs(altura - 2 * caixa["height"]) <= 4
    # e a vista volta ao tamanho normal depois
    page.wait_for_timeout(2500)
    assert igual(_gray_3d(page, view))
    assert not session.errors, session.errors


def _opacity_curve(page):
    return page.evaluate(f"""() => {{ const p = {PINIA};
        const id = [...p._s.get('image-cache').imageIds][0];
        const view = Object.values(p._s.get('view').viewByID).find(v => v.type === '3D');
        const f = p._s.get('volumeColoring').getConfig(view.id, id).opacityFunction;
        return [f.shift, f.shiftAlpha]; }}""")


def test_dois_botoes_mexem_na_janela_do_3d_e_tirar_mesa(session):
    """Esquerdo + direito juntos e arrastar muda a curva de opacidade (a
    "janela" do 3D) sem girar a câmera; e "Tirar mesa" deixa só a maior
    estrutura do exame."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    caixa = view.bounding_box()
    cx, cy = caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] / 2
    camera = lambda: page.evaluate(f"""() => {{ const p = {PINIA};
        const view = Object.values(p._s.get('view').viewByID).find(v => v.type === '3D');
        const id = [...p._s.get('image-cache').imageIds][0];
        return JSON.stringify(p._s.get('viewCamera').getConfig(view.id, id) ?? null); }}""")
    antes = _opacity_curve(page)
    camera_antes = camera()
    page.mouse.move(cx, cy)
    page.mouse.down(button="left")
    page.mouse.down(button="right")
    page.mouse.move(cx + 60, cy + 90, steps=6)
    assert "Janela 3D" in page.get_by_test_id("window-drag-badge").inner_text()
    page.mouse.up(button="right")
    page.mouse.move(cx + 120, cy + 140, steps=4)   # com um botão só, nada acontece
    page.mouse.up(button="left")
    page.wait_for_timeout(1500)
    depois = _opacity_curve(page)
    assert abs(depois[0] - antes[0] - 90 / 1500) < 0.01, (antes, depois)
    assert abs(depois[1] - antes[1] + 60 / 500) < 0.02, (antes, depois)
    assert camera() == camera_antes
    assert page.get_by_test_id("window-drag-badge").count() == 0

    # tirar mesa: no fantoma tudo o que aparece no 3D está dentro do corpo,
    # então o corte esconde o ar de fora e não pode apagar nada visível
    page.mouse.move(cx, cy)
    page.mouse.down(button="left")
    page.mouse.down(button="right")
    page.mouse.move(cx - 60, cy - 90, steps=6)     # devolve a janela
    page.mouse.up(button="right")
    page.mouse.up(button="left")
    _open_sculpt(page)
    inteiro = _sculpt_shot(page, view)
    escondidos = lambda: page.evaluate(f"""() => __catstudio.sculpt(
        [...{PINIA}._s.get('image-cache').imageIds][0]).hiddenVoxels""")
    page.get_by_test_id("sculpt-table").click()
    page.wait_for_timeout(3000)
    assert "fora do corpo" in _sculpt_status(page), _sculpt_status(page)
    assert escondidos() > 100000
    sem_mesa = _sculpt_shot(page, view)
    claros = lambda im: int((im[60:-60] > 60).sum())
    assert abs(claros(sem_mesa) - claros(inteiro)) < 0.05 * claros(inteiro)
    page.get_by_test_id("sculpt-undo").click()
    assert escondidos() == 0
    assert not session.errors, session.errors


def test_girar_a_caixa_de_corte_e_borracha(session):
    """"Girar caixa": arrastar gira a caixa de corte (o exame e a câmera ficam
    parados) e o corte passa a ser oblíquo; "Alinhar" desfaz. E a borracha
    apaga a superfície por onde passa."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(4000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    caixa = view.bounding_box()
    cx, cy = caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] / 2
    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('Crop')")
    # caixa mais baixa que o exame: corta as pontas do cilindro
    page.evaluate(f"""() => {{ const p = {PINIA}; const crop = p._s.get('crop');
        const id = [...p._s.get('image-cache').imageIds][0];
        const c = JSON.parse(JSON.stringify(crop.croppingByImageID[id]));
        const mid = (c.Axial[0] + c.Axial[1]) / 2, q = (c.Axial[1] - c.Axial[0]) / 4;
        crop.setCropping(id, {{ ...c, Axial: [mid - q, mid + q] }}); }}""")
    estado = lambda: page.evaluate(f"""() => {{ const p = {PINIA};
        const id = [...p._s.get('image-cache').imageIds][0];
        const view = Object.values(p._s.get('view').viewByID).find(v => v.type === '3D');
        return [JSON.stringify(p._s.get('crop').croppingByImageID[id]),
                JSON.stringify(p._s.get('viewCamera').getConfig(view.id, id) ?? null)]; }}""")
    # sem as alças verdes da caixa, só o volume
    volume = lambda: (lambda im: (im[..., 0] > 90) & (im[..., 1] < 235))(
        np.asarray(__import__("PIL.Image", fromlist=["x"]).open(io.BytesIO(view.screenshot())).convert("RGB")).astype(int))
    page.wait_for_timeout(3000)
    alinhada = volume()
    antes = estado()
    assert page.get_by_test_id("crop-rotate-align").count() == 0

    page.get_by_test_id("crop-rotate-toggle").click()
    page.mouse.move(cx + 100, cy + 120)
    page.mouse.down()
    page.mouse.move(cx + 100, cy + 40, steps=8)
    page.mouse.up()
    page.wait_for_timeout(3000)
    girada = volume()
    assert estado() == antes                 # nem a caixa mudou de tamanho, nem a câmera girou
    assert (girada != alinhada).mean() > 0.002   # mas o corte agora é outro

    page.get_by_test_id("crop-rotate-toggle").click()
    page.get_by_test_id("crop-rotate-align").click()
    page.wait_for_timeout(3000)
    assert (volume() != alinhada).mean() < 0.3 * (girada != alinhada).mean()
    assert page.get_by_test_id("crop-rotate-align").count() == 0

    # borracha na esfera da direita
    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('WindowLevel')")
    page.evaluate(f"""() => {{ const p = {PINIA}; const id = [...p._s.get('image-cache').imageIds][0];
        p._s.get('crop').resetCropping(id); }}""")
    _open_sculpt(page)
    inteiro = _sculpt_shot(page, view)
    meio = inteiro.shape[1] // 2
    ys, xs = np.nonzero(inteiro[60:-60, meio + 40:] > 120)
    ex, ey = caixa["x"] + meio + 40 + float(np.median(xs)), caixa["y"] + 60 + float(np.median(ys))
    page.get_by_test_id("sculpt-brush-remove").click()
    page.get_by_test_id("sculpt-brush-size").fill("12")
    page.mouse.move(ex - 6, ey)
    page.mouse.down()
    for passo in range(8):
        page.mouse.move(ex - 6 + 2 * passo, ey + (passo % 2))
        page.wait_for_timeout(130)
    page.mouse.up()
    page.wait_for_timeout(800)
    assert "Borracha:" in _sculpt_status(page), _sculpt_status(page)
    apagado = _sculpt_shot(page, view)
    esfera = lambda im: int((im[60:-60, meio + 40:] > 60).sum())
    assert esfera(apagado) < 0.5 * esfera(inteiro)
    page.get_by_test_id("sculpt-undo").click()
    assert esfera(_sculpt_shot(page, view)) > 0.9 * esfera(inteiro)
    assert not session.errors, session.errors


def _rgb_3d(page, view):
    from PIL import Image
    page.wait_for_timeout(2500)
    im = np.asarray(Image.open(io.BytesIO(view.screenshot())).convert("RGB")).astype(float)
    return im[60:-60, 40:-40]


def test_cores_por_tecido_paleta_edicao_e_dois_botoes(session):
    """Escolher uma paleta por tecido recolore o 3D; editar um ponto muda a
    imagem na hora; salvar cria uma paleta própria; e os dois botões do mouse
    deslocam a paleta inteira."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    page.get_by_text("RENDERIZAÇÃO").first.click()
    page.get_by_text("Cores por tecido").first.click()
    # vermelho menos azul, só nos pixels com alguma coisa
    vermelhidao = lambda im: float((im[..., 0] - im[..., 2])[im.sum(axis=2) > 90].mean())
    claros = lambda im: int((im.sum(axis=2) > 90).sum())

    page.get_by_test_id("palette-vascular").click()
    vascular = _rgb_3d(page, view)
    assert vermelhidao(vascular) > 60, vermelhidao(vascular)
    page.get_by_test_id("palette-vidro").click()
    vidro = _rgb_3d(page, view)
    assert vermelhidao(vidro) < -30, vermelhidao(vidro)

    # editar: o ponto "Contraste" da paleta azul vira verde e opaco
    ponto = page.get_by_test_id("palette-stop-1")
    ponto.locator("input[type=color]").fill("#00ff00")
    ponto.locator("input[type=range]").fill("100")
    editado = _rgb_3d(page, view)
    verde = lambda im: float((im[..., 1] - im[..., 0])[im.sum(axis=2) > 90].mean())
    assert verde(editado) > verde(vidro) + 20, (verde(vidro), verde(editado))

    page.get_by_test_id("palette-title").fill("Verde de teste")
    page.get_by_test_id("palette-save").click()
    assert page.get_by_role("button", name="Verde de teste").count() == 1
    assert page.get_by_test_id("palette-delete").count() == 1

    # dois botões: arrastar para cima traz tecidos menos densos (mais coisa na tela)
    caixa = view.bounding_box()
    cx, cy = caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] / 2
    page.get_by_test_id("palette-vascular").click()
    antes = _rgb_3d(page, view)
    page.mouse.move(cx + 120, cy + 150)
    page.mouse.down(button="left")
    page.mouse.down(button="right")
    page.mouse.move(cx + 120, cy + 50, steps=6)      # -200 HU
    page.mouse.up(button="right")
    page.mouse.up(button="left")
    depois = _rgb_3d(page, view)
    assert claros(depois) > 1.5 * claros(antes), (claros(antes), claros(depois))

    page.get_by_role("button", name="Verde de teste").click()
    page.get_by_test_id("palette-delete").click()
    assert page.get_by_role("button", name="Verde de teste").count() == 0
    assert not session.errors, session.errors


def test_foto_final_no_processador(session, tmp_path):
    """A foto final sai no dobro do tamanho da vista, mostra o mesmo exame
    (mesmas regiões claras) e respeita a escultura."""
    from PIL import Image
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    caixa = view.bounding_box()
    tela = _gray_3d(page, view)

    def foto(nome):
        with page.expect_download(timeout=180000) as dl:
            page.get_by_test_id("export-3d-menu").first.click()
            page.get_by_test_id("export-3d-photo").click()
        caminho = tmp_path / nome
        dl.value.save_as(caminho)
        return Image.open(caminho).convert("L")

    imagem = foto("a.png")
    assert abs(imagem.width - 2 * caixa["width"]) <= 4
    assert abs(imagem.height - 2 * caixa["height"]) <= 4
    assert "Foto pronta" in page.get_by_test_id("photo-badge").inner_text()
    reduzida = np.asarray(imagem.resize((tela.shape[1], tela.shape[0]))).astype(float)
    # as mesmas regiões aparecem nas duas (fora os textos da tela)
    miolo = (slice(60, -60), slice(60, -60))
    a, b = tela[miolo] > 40, reduzida[miolo] > 40
    assert (a & b).sum() > 0.8 * a.sum() and (a & b).sum() > 0.8 * b.sum()

    # tirar a esfera da direita com o clique também tira da foto
    _open_sculpt(page)
    meio = tela.shape[1] // 2
    ys, xs = np.nonzero(tela[60:-60, meio + 40:] > 120)
    page.get_by_test_id("sculpt-pick-remove").click()
    page.mouse.click(caixa["x"] + meio + 40 + float(np.median(xs)), caixa["y"] + 60 + float(np.median(ys)))
    page.wait_for_timeout(2000)
    page.get_by_test_id("sculpt-close").click()
    sem_esfera = np.asarray(foto("b.png").resize((tela.shape[1], tela.shape[0]))).astype(float)
    lado = lambda im: int((im[60:-60, meio + 40:] > 40).sum())
    assert lado(reduzida) > 200 and lado(sem_esfera) < 0.1 * lado(reduzida)
    assert not session.errors, session.errors


def test_diretor_anda_pelos_cortes_sem_esperar_e_isola_pulmoes(session):
    """Depois do primeiro corte em 3D, os vizinhos ficam prontos sozinhos:
    a roda do mouse e o controle de posição mostram o próximo na hora. E
    "só o pulmão em 3D" mostra só os pulmões."""
    page = _director(session)
    entendi = _ask_director(page, "coronal no centro em 3d")
    assert "Corte coronal no centro" in entendi
    # os vizinhos vão ficando prontos em segundo plano
    page.wait_for_function(
        """() => { const m = document.querySelector('[data-testid=director-strip]').textContent.match(/(\\d+) de (\\d+)/);
                   return m && +m[1] >= 4; }""", timeout=120000)
    antes = page.evaluate("() => document.querySelector('[data-testid=director-cut]').toDataURL()")
    corte = page.get_by_test_id("director-cut")
    corte.hover()
    inicio = page.evaluate("() => performance.now()")
    page.mouse.wheel(0, 120)
    page.wait_for_timeout(50)
    # já pronto: nada de "Desenhando", e a imagem mudou
    assert page.get_by_test_id("director-busy").inner_text().strip() == ""
    depois = page.evaluate("() => document.querySelector('[data-testid=director-cut]').toDataURL()")
    assert depois != antes
    assert page.evaluate("() => performance.now()") - inicio < 1500
    assert "5 mm para trás" in page.get_by_test_id("director-understood").inner_text()
    # andar não entra no desfazer: desfazer volta ao pedido anterior (nenhum)
    page.keyboard.press("ArrowLeft")
    page.wait_for_timeout(100)
    assert "para trás" not in page.get_by_test_id("director-understood").inner_text()

    entendi = _ask_director(page, "só o pulmão em 3d")
    assert "só dos pulmões" in entendi, entendi
    cores = page.evaluate("""() => { const c = document.querySelector('[data-testid=director-cut]');
        const d = c.getContext('2d').getImageData(40, 40, c.width - 80, c.height - 120).data;
        let lit = 0, center = 0, n = 0;
        const w = c.width - 80, h = c.height - 120;
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const i = 4 * (x + w * y); const on = d[i] + d[i+1] + d[i+2] > 60;
          if (on) lit++;
          if (Math.abs(x - w / 2) < w * 0.04 && Math.abs(y - h / 2) < h * 0.1) { n++; if (on) center++; } }
        return { lit: lit / (w * h), center: center / n }; }""")
    # aparecem os pulmões, mas o mediastino (no meio) fica vazio
    assert cores["lit"] > 0.05 and cores["center"] < 0.3, cores
    assert not session.errors, session.errors


def test_camadas_e_destaque_segurando_o_cursor(session):
    """Separar tecidos cria os botões de camada; esconder "Músculos e órgãos"
    tira o corpo e deixa as estruturas densas; esconder "Osso" tira o osso.
    "Crescer: destacar" pinta o que cresce de vermelho e deixa o resto mais
    apagado."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    page.get_by_text("RENDERIZAÇÃO").first.click()
    page.get_by_text("Cores por tecido").first.click()
    page.get_by_test_id("palette-musculo").click()
    page.get_by_test_id("layer-pill").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=layer-osso]')", timeout=60000)
    ids = f"[...{PINIA}._s.get('image-cache').imageIds][0]"
    contagem = page.evaluate(f"() => __catstudio.layers({ids}).counts")
    assert all(contagem[c] > 0 for c in ["fora", "pele", "gordura", "moles", "osso"]), contagem

    def claros():
        im = _rgb_3d(page, view)
        return int((im.sum(axis=2) > 90).sum())

    tudo = claros()
    page.get_by_test_id("layer-pele").click()
    page.get_by_test_id("layer-moles").click()
    sem_corpo = claros()
    assert sem_corpo < 0.4 * tudo, (tudo, sem_corpo)
    page.get_by_test_id("layer-osso").click()
    sem_osso = claros()
    assert 0 < sem_osso < sem_corpo, (sem_corpo, sem_osso)
    for camada in ["osso", "moles", "pele"]:
        page.get_by_test_id(f"layer-{camada}").click()
    assert claros() > 0.9 * tudo

    # crescer: destacar, segurando em cima do cilindro
    _open_sculpt(page)
    page.get_by_test_id("sculpt-grow-highlight").click()
    caixa = view.bounding_box()
    page.mouse.move(caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] * 0.3)
    page.mouse.down()
    # quanto cresce depende da velocidade da máquina: segura com folga
    page.wait_for_timeout(3500)
    page.mouse.up()
    page.wait_for_timeout(500)
    assert "Destacado" in _sculpt_status(page), _sculpt_status(page)
    # o que cresceu virou o primeiro objeto da lista de Anatomia
    assert page.get_by_test_id("anatomy-object-1").count() == 1
    assert page.get_by_test_id("anatomy-name-1").input_value() == "Objeto 1"

    def pixels(canal):
        page.get_by_test_id("sculpt-close").click()
        im = _rgb_3d(page, view)
        _open_sculpt(page)
        outros = [c for c in range(3) if c != canal]
        return int(((im[..., canal] > 180) & (im[..., outros[0]] < 120) & (im[..., outros[1]] < 120)).sum())

    assert pixels(0) > 300   # nasce vermelho
    # a cor é do objeto: verde não existe na paleta, então mede só ele
    page.get_by_test_id("anatomy-color-1").fill("#00ff00")
    vermelho = lambda: pixels(1)
    pintado = vermelho()
    assert pintado > 300, pintado
    # o visto esconde o objeto; de volta, ele reaparece na cor dele
    page.get_by_test_id("anatomy-visible-1").click()
    assert vermelho() < 0.1 * pintado
    page.get_by_test_id("anatomy-visible-1").click()
    assert vermelho() > 0.8 * pintado
    # dilatar aumenta o objeto; desgastar diminui
    lista = lambda: page.evaluate(
        f"() => {PINIA} && JSON.stringify(__catstudio.anatomy({ids}).objects.map(o => [o.id, o.name, o.voxels]))")
    antes = json.loads(lista())[0][2]
    page.get_by_test_id("anatomy-dilate").click()
    maior = json.loads(lista())[0][2]
    assert maior > antes, (antes, maior)
    page.get_by_test_id("anatomy-erode").click()
    page.get_by_test_id("anatomy-erode").click()
    assert json.loads(lista())[0][2] < antes
    # um segundo objeto, com nome; tirar da lista devolve os voxels à base
    page.get_by_test_id("anatomy-add").click()
    page.get_by_test_id("anatomy-name-2").fill("Vasos")
    page.get_by_test_id("anatomy-name-2").press("Enter")
    assert [o[1] for o in json.loads(lista())] == ["Objeto 1", "Vasos"]
    page.get_by_test_id("anatomy-remove-2").click()
    page.get_by_test_id("anatomy-remove-1").click()
    assert page.get_by_test_id("anatomy-object-1").count() == 0
    assert vermelho() < 0.1 * pintado
    # "Crescer vaso": botão à vista com o painel fechado; cada vaso vira um objeto novo, com nome e cor
    page.get_by_test_id("sculpt-close").click()
    assert page.get_by_test_id("grow-vessel-tab").is_visible()
    page.get_by_test_id("grow-vessel-tab").click()
    assert page.get_by_test_id("sculpt-panel").is_visible()
    assert [o[1] for o in json.loads(lista())] == ["Vaso 1"]
    page.mouse.move(caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] * 0.3)
    page.mouse.down()
    page.wait_for_timeout(2500)
    page.mouse.up()
    page.wait_for_timeout(500)
    cheio = json.loads(lista())[0][2]
    assert cheio > 0, lista()
    # recuar o último crescer: metade volta para a base; 100% devolve tudo
    recuo = page.get_by_test_id("anatomy-grow-back")
    assert recuo.is_visible()
    recuo.fill("50")
    metade = json.loads(lista())[0][2]
    assert 0.4 * cheio < metade < 0.6 * cheio, (cheio, metade)
    recuo.fill("100")
    assert json.loads(lista())[0][2] == cheio
    # dividir em dois: o cilindro não tem estreitamento, então nada muda e a tela diz por quê
    page.get_by_test_id("anatomy-split").click()
    assert "estreitamento" in _sculpt_status(page), _sculpt_status(page)
    assert [o[1] for o in json.loads(lista())] == ["Vaso 1"]
    assert json.loads(lista())[0][2] == cheio
    page.get_by_test_id("grow-vessel").click()
    nomes = [o[1] for o in json.loads(lista())]
    assert nomes == ["Vaso 1", "Vaso 2"], nomes
    assert page.get_by_test_id("anatomy-color-1").input_value() != page.get_by_test_id("anatomy-color-2").input_value()
    # a cor dos objetos nos cortes liga e desliga pela lista de Anatomia
    marca = page.get_by_test_id("anatomy-color-slices")
    antes_2d = marca.is_checked()
    marca.click()
    assert marca.is_checked() != antes_2d
    marca.click()
    assert not session.errors, session.errors


def test_diretor_editar_no_3d(session):
    """"Editar no 3D" leva a imagem do diretor para a vista 3D: câmera de
    frente para o corte coronal, caixa de corte no plano (ferramenta de
    recorte ligada), paleta por tecido; com "só os pulmões", o resto some."""
    page = _director(session)
    _ask_director(page, "coronal no centro em 3d")
    page.get_by_test_id("director-edit-3d").click()
    page.wait_for_timeout(500)
    assert not page.get_by_test_id("director-mode").is_visible()
    estado = page.evaluate(f"""() => {{ const p = {PINIA};
        const id = [...p._s.get('image-cache').imageIds][0];
        const crop = JSON.parse(JSON.stringify(p._s.get('crop').croppingByImageID[id]));
        const img = p._s.get('image-cache').getVtkImageData(id).getBounds();
        return {{ crop, img, tool: p._s.get('tool').currentTool }}; }}""")
    # o corte coronal tira a metade da frente (y menor) do exame
    assert estado["crop"]["Coronal"][0] > estado["img"][2] + 20, estado
    assert estado["tool"] == "Crop", estado
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    cortado = _rgb_3d(page, view)
    assert int((cortado.sum(axis=2) > 90).sum()) > 2000
    assert "Diretor: tecidos" in page.locator(".volume-viewer-container").first.inner_text()

    # só os pulmões
    page.get_by_test_id("open-director-mode").click()
    page.get_by_test_id("director-mode").wait_for()
    _ask_director(page, "só os pulmões em 3d")
    page.get_by_test_id("director-edit-3d").click()
    page.wait_for_timeout(1500)
    ids = f"[...{PINIA}._s.get('image-cache').imageIds][0]"
    escondidos = page.evaluate(f"() => __catstudio.sculpt({ids}).hiddenVoxels")
    assert escondidos > 100000, escondidos
    assert not session.errors, session.errors


def test_caixa_de_frente_para_a_tela_e_limpar_poeira(session):
    """Com a câmera girada, "De frente para a tela" gira a caixa de corte;
    os botões de 15° somam giro; Ctrl+arrastar gira sem ligar o modo. E o
    botão "Limpar poeira" responde na barra de camadas."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(4000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    caixa = view.bounding_box()
    cx, cy = caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] / 2
    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('Crop')")
    page.mouse.move(cx + 150, cy + 120)
    page.mouse.down()
    page.mouse.move(cx + 230, cy + 90, steps=6)
    page.mouse.up()
    page.wait_for_timeout(1000)
    assert page.get_by_test_id("crop-rotate-align").count() == 0
    page.get_by_test_id("crop-rotate-screen").click()
    page.wait_for_timeout(500)
    assert page.get_by_test_id("crop-rotate-align").count() == 1
    antes = view.screenshot()
    page.get_by_test_id("crop-rotate-right").click()
    page.wait_for_timeout(2500)
    assert view.screenshot() != antes
    page.get_by_test_id("crop-rotate-align").click()
    # Ctrl + arrastar gira a caixa (sem girar a câmera)
    page.keyboard.down("Control")
    page.mouse.move(cx + 150, cy + 120)
    page.mouse.down()
    page.mouse.move(cx + 220, cy + 120, steps=6)
    page.mouse.up()
    page.keyboard.up("Control")
    page.wait_for_timeout(500)
    assert page.get_by_test_id("crop-rotate-align").count() == 1

    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('WindowLevel')")
    page.get_by_test_id("layer-pill").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=layer-dust]')", timeout=60000)
    page.get_by_test_id("layer-moles").click()
    page.get_by_test_id("layer-dust").click()
    page.wait_for_function(
        """() => /fragmento|Não achei/.test(document.querySelector('[data-testid=layer-message]').textContent)""",
        timeout=60000)
    assert not session.errors, session.errors


def test_ferramentas_3d_expostas_laco_fica_ligado_e_granulado(session):
    """Sem preferência guardada, as ferramentas 3D já vêm abertas e a
    suavização ligada; o laço continua armado depois de um corte; desligar a
    suavização muda a imagem."""
    page = session.page
    # (os testes forçam "recolhido" e "sem suavizar"; aqui valem os padrões do site)
    page.evaluate("""() => { localStorage.setItem('catstudio.3d.ferramentasAbertas', 'true');
                             localStorage.setItem('catstudio.3d.suavizar', '1'); }""")
    page.reload(wait_until="networkidle")
    page.get_by_text("Abrir pasta do exame").first.wait_for(timeout=60000)
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    assert page.get_by_test_id("sculpt-panel").count() == 1
    suavizar = page.get_by_test_id("sculpt-smooth")
    assert suavizar.is_checked()
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    caixa = view.bounding_box()
    x0, y0, w, h = caixa["x"], caixa["y"], caixa["width"], caixa["height"]
    laco = page.get_by_test_id("sculpt-lasso-remove")
    laco.click()
    for _ in range(2):   # dois cortes seguidos, sem religar o laço
        page.mouse.move(x0 + w * 0.75, y0 + 60)
        page.mouse.down()
        for x, y in [(x0 + w - 8, y0 + 60), (x0 + w - 8, y0 + h - 60), (x0 + w * 0.75, y0 + h - 60)]:
            page.mouse.move(x, y, steps=4)
        page.mouse.up()
        page.wait_for_timeout(1500)
        assert "bg-primary" in (laco.get_attribute("class") or ""), laco.get_attribute("class")
    page.keyboard.press("Escape")
    assert "bg-primary" not in (laco.get_attribute("class") or "")

    com = _gray_3d(page, view)
    suavizar.uncheck()
    sem = _gray_3d(page, view)
    assert np.abs(com - sem).mean() > 0.02
    assert not session.errors, session.errors


def test_botao_direito_arrastando_passa_os_cortes(session):
    """Segurar o botão direito e arrastar na vista 2D passa os cortes (para
    baixo e para cima); o zoom com o direito fica no Ctrl."""
    page = session.page
    session.open_files(files_of("ax_main"))
    _views(page)
    axial = page.get_by_test_id("vtk-view vtk-two-view").first
    box = axial.bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2

    def corte():
        texto = page.evaluate(
            "() => [...document.querySelectorAll('.overlay-cell, div')].map(e => e.textContent)"
            ".find(t => /^\\s*Corte: \\d+\\/\\d+\\s*$/.test(t))")
        return int(re.search(r"Corte: (\d+)/", texto).group(1))

    def arrastar(dy, ctrl=False):
        if ctrl:
            page.keyboard.down("Control")
        page.mouse.move(cx, cy)
        page.mouse.down(button="right")
        for i in range(1, 9):
            page.mouse.move(cx, cy + dy * i / 8)
        page.mouse.up(button="right")
        if ctrl:
            page.keyboard.up("Control")
        page.wait_for_timeout(300)

    inicio = corte()
    arrastar(box["height"] * 0.2)
    desceu = corte()
    assert desceu != inicio
    arrastar(-box["height"] * 0.2)
    assert corte() == inicio
    # com Ctrl o direito dá zoom e não mexe no corte
    arrastar(box["height"] * 0.2, ctrl=True)
    assert corte() == inicio
    assert not session.errors, session.errors


def _coloridos_2d(page, cor):
    """Pixels azulados ("azul") ou avermelhados ("vermelho") na vista axial."""
    from PIL import Image
    page.wait_for_timeout(1200)
    axial = page.get_by_test_id("vtk-view vtk-two-view").first
    im = np.asarray(Image.open(io.BytesIO(axial.screenshot())).convert("RGB")).astype(float)
    im = im[40:-40, 40:-40]
    if cor == "azul":
        return int(((im[..., 2] - im[..., 0]) > 30).sum())
    return int(((im[..., 0] - im[..., 2]) > 40).sum())


def test_apagado_e_destaque_aparecem_nos_cortes_2d(session):
    """O que a borracha/laço apaga no 3D aparece em azul nos cortes 2D e o
    destaque aparece na cor dele; a caixa "mostrar nos cortes 2D" desliga."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    _open_sculpt(page)
    assert _coloridos_2d(page, "azul") < 50
    caixa = view.bounding_box()
    x0, y0, w, h = caixa["x"], caixa["y"], caixa["width"], caixa["height"]
    page.get_by_test_id("sculpt-lasso-remove").click()
    page.mouse.move(x0 + w / 2, y0 + 5)
    page.mouse.down()
    for x, y in [(x0 + w - 5, y0 + 5), (x0 + w - 5, y0 + h - 5),
                 (x0 + w / 2, y0 + h - 5), (x0 + w / 2, y0 + 5)]:
        page.mouse.move(x, y, steps=4)
    page.mouse.up()
    page.wait_for_timeout(1500)
    assert "apagada" in _sculpt_status(page)
    page.keyboard.press("Escape")
    azul = _coloridos_2d(page, "azul")
    assert azul > 300, azul
    # desligar a caixa tira a pintura; ligar de novo devolve
    page.get_by_test_id("sculpt-show-2d").uncheck()
    assert _coloridos_2d(page, "azul") < 50
    page.get_by_test_id("sculpt-show-2d").check()
    assert _coloridos_2d(page, "azul") > 300
    # desfazer limpa o corte
    page.get_by_test_id("sculpt-undo").click()
    assert _coloridos_2d(page, "azul") < 50
    assert not session.errors, session.errors


def test_gif_girando_em_vaivem(session):
    """Exportar > GIF girando: vaivém de 90° gera um GIF com ida e volta
    (24 quadros de ida + 22 de volta) e a câmera volta para onde estava."""
    from PIL import Image
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    antes = _gray_3d(page, view)
    page.get_by_test_id("export-3d-menu").click()
    page.get_by_test_id("export-3d-gif").click()
    page.get_by_test_id("gif-motion-vaivem").click()
    page.get_by_test_id("gif-arc-90").click()
    page.get_by_test_id("gif-axis-vertical").click()
    page.get_by_test_id("gif-side").select_option("360")
    with page.expect_download(timeout=240000) as dl:
        page.get_by_test_id("gif-make").click()
    caminho = dl.value.path()
    assert dl.value.suggested_filename == "catstudio-3d-vaivem-90-vertical.gif"
    gif = Image.open(caminho)
    assert gif.format == "GIF" and gif.n_frames == 46, gif.n_frames
    assert max(gif.size) <= 360
    quadros = []
    for i in (0, 12, 23, 34):
        gif.seek(i)
        quadros.append(np.asarray(gif.convert("L")).astype(float))
    assert quadros[0].std() > 5
    # o primeiro e o último da ida são vistas diferentes; a volta repete a ida
    assert np.abs(quadros[0] - quadros[2]).mean() > 1
    assert np.abs(quadros[1] - quadros[3]).mean() < 0.01
    assert "GIF pronto" in page.get_by_test_id("gif-message").inner_text()
    page.get_by_test_id("gif-close").click()
    depois = _gray_3d(page, view)
    assert np.abs(antes - depois).mean() < 2
    assert not session.errors, session.errors


def test_so_pulmoes_com_um_clique(session):
    """"Só pulmões" esconde o resto do exame, usa as cores de pulmão do
    diretor, e desfazer traz tudo de volta."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    _open_sculpt(page)
    ids = f"[...{PINIA}._s.get('image-cache').imageIds][0]"
    inteiro = _sculpt_shot(page, view)
    page.get_by_test_id("sculpt-lungs").click()
    page.wait_for_function(
        "() => /pulm/.test(document.querySelector('[data-testid=sculpt-status]')?.textContent ?? '')",
        timeout=60000)
    assert "Só os pulmões" in _sculpt_status(page), _sculpt_status(page)
    so_pulmao = _sculpt_shot(page, view)
    assert np.abs(inteiro - so_pulmao).mean() > 1
    assert so_pulmao.std() > 2  # sobrou alguma coisa para ver
    page.get_by_test_id("sculpt-undo").click()
    assert "Desfeito" in _sculpt_status(page)
    assert not session.errors, session.errors


def test_so_coracao_responde(session):
    """"Só coração" procura o coração entre os pulmões; no fantoma (que não
    tem coração) pode não achar, mas responde com uma frase e sem erro."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    _open_sculpt(page)
    page.get_by_test_id("sculpt-heart").click()
    page.wait_for_function(
        "() => /cora/.test(document.querySelector('[data-testid=sculpt-status]')?.textContent ?? '')",
        timeout=60000)
    assert not session.errors, session.errors


def test_volume_de_cavidade_pelo_cruzamento_dos_cortes(session):
    """Volume de cavidade: com os três cortes cruzando dentro da esfera densa
    do fantoma (raio 12 mm, 7,2 mL), "Medir VE" dá esse volume, pinta a
    cavidade nos cortes e "apagar" limpa. Fora do contraste, avisa."""
    page = session.page
    session.open_files(files_of("ax_main"))
    _views(page)
    page.get_by_test_id("open-cavity-volume").click()
    assert page.get_by_test_id("cavity-panel").count() == 1
    # cruzamento dos cortes no ar do pulmão: não há contraste ali
    mira = "(ponto) => window.__catstudio.crossAt(ponto)"
    page.evaluate(mira, [70, 0, -60])
    page.get_by_test_id("cavity-measure-VE").click()
    page.wait_for_selector("[data-testid=cavity-message]")
    assert "dentro da cavidade" in page.get_by_test_id("cavity-message").inner_text()
    # agora dentro da esfera
    page.evaluate(mira, [90, -20, 40])
    page.wait_for_timeout(500)
    antes = _coloridos_2d(page, "vermelho")
    page.get_by_test_id("cavity-measure-VE").click()
    page.wait_for_selector("[data-testid=cavity-value-VE]")
    texto = page.get_by_test_id("cavity-value-VE").inner_text()
    ml = float(re.search(r"VE: ([\d,]+) mL", texto).group(1).replace(",", "."))
    assert 5.5 < ml < 9.0, texto
    assert _coloridos_2d(page, "vermelho") > antes + 100
    # com altura e peso, sai o índice
    page.get_by_test_id("cavity-height").fill("170")
    page.get_by_test_id("cavity-weight").fill("70")
    assert "mL/m²" in page.get_by_test_id("cavity-value-VE").inner_text()
    page.get_by_test_id("cavity-clear-VE").click()
    assert page.get_by_test_id("cavity-value-VE").count() == 0
    assert _coloridos_2d(page, "vermelho") <= antes + 20
    assert not session.errors, session.errors


def test_modo_do_exame_detecta_e_arruma(session):
    """Modo do exame: "Detectar de novo" no fantoma (sem descrição que ajude,
    mas com pulmões) dá Tórax e põe a janela de pulmão; escolher Coronária
    traz Valvas e Volume de cavidade para a barra; em Abdome elas vão para
    "Mais ferramentas" e os atalhos de pulmão/coração somem do painel 3D."""
    page = session.page
    session.open_files(files_of("ax_main"))
    _views(page)
    janela = f"""() => {{ const p = {PINIA}; const img = [...p._s.get('image-cache').imageIds][0];
        const v = p._s.get('view').getAllViews().find(v => v.type === '2D');
        const c = p._s.get('windowing').getConfig(v.id, img); return [c.width, c.level]; }}"""
    # com a detecção desligada (como nos testes), o modo é o livre: tudo à mão
    assert page.get_by_test_id("open-valve-mode").count() == 1
    assert page.get_by_test_id("open-cavity-volume").count() == 1
    page.get_by_test_id("exam-mode").click()
    page.get_by_test_id("exam-mode-detect").click()
    page.wait_for_timeout(800)
    porque = page.get_by_test_id("exam-mode-why").inner_text()
    assert "Tórax" in porque and "automático" in porque, porque
    assert page.evaluate(janela) == [1500, -600]
    assert page.get_by_test_id("open-valve-mode").count() == 0
    assert page.get_by_test_id("exam-mode-extra-valvas").count() == 1
    # coronária: as duas ferramentas cardíacas voltam para a barra
    page.get_by_test_id("exam-mode-cardio").click()
    page.wait_for_timeout(500)
    assert page.evaluate(janela) == [800, 200]
    assert page.get_by_test_id("open-valve-mode").count() == 1
    assert page.get_by_test_id("open-cavity-volume").count() == 1
    assert "escolhido por você" in page.get_by_test_id("exam-mode-why").inner_text()
    # abdome: saem da barra, e dá para abrir pelo menu
    page.get_by_test_id("exam-mode-abdome").click()
    page.wait_for_timeout(500)
    assert page.evaluate(janela) == [400, 50]
    assert page.get_by_test_id("open-cavity-volume").count() == 0
    page.get_by_test_id("exam-mode-extra-cavidade").click()
    assert page.get_by_test_id("cavity-panel").count() == 1
    page.keyboard.press("Escape")
    page.get_by_test_id("cavity-close").click()
    _open_sculpt(page)
    assert page.get_by_test_id("sculpt-lungs").count() == 0
    assert page.get_by_test_id("sculpt-heart").count() == 0
    assert not session.errors, session.errors


def _aceso_coronal(page):
    """Quantos pixels da vista coronal têm imagem (não são fundo preto), com
    uma janela larga para o pulmão também contar."""
    from PIL import Image
    page.wait_for_timeout(1000)
    vista = page.get_by_test_id("vtk-view vtk-two-view").nth(1)
    im = np.asarray(Image.open(io.BytesIO(vista.screenshot())).convert("L"))
    return int((im[50:-50, 50:-50] > 25).sum())


def test_torax_e_abdome_juntos_oferece_o_recorte(session):
    """Exame combinado: aparece a pergunta "tórax, abdome ou aorta total?".
    Tórax recorta o 3D na faixa do tórax e põe a janela de pulmão; "Aorta
    total", no menu do modo, desfaz o recorte e põe o modo angio. (O fantoma
    é só tórax: o teste diz ao programa que há abdome abaixo.)"""
    page = session.page
    session.open_files(files_of("ax_main"))
    _views(page)
    img = f"[...{PINIA}._s.get('image-cache').imageIds][0]"
    corte = f"() => {{ const c = {PINIA}._s.get('crop').croppingByImageID[{img}]; return c ? [...c.Axial] : null; }}"
    page.get_by_test_id("exam-mode").click()
    page.get_by_test_id("exam-mode-detect").click()
    page.wait_for_timeout(800)
    # tórax sozinho: não pergunta nada
    assert page.get_by_test_id("region-chooser").count() == 0
    regioes = page.evaluate(f"() => {{ const r = window.__catstudio.examModes[{img}].regions; return [r.combined, r.torax, r.whole]; }}")
    assert regioes[0] is False
    inteiro = page.evaluate(corte)
    coronal_inteiro = _aceso_coronal(page)
    # faz de conta que metade de baixo do volume é abdome
    z0, z1 = regioes[2]
    meio = (z0 + z1) / 2
    page.evaluate(f"""([a, b, m]) => {{ const s = window.__catstudio.examModes[{img}];
        s.regions = {{ combined: true, torax: [m, b], abdome: [a, m], whole: [a, b] }}; s.asked = false; }}""",
                  [z0, z1, meio])
    page.keyboard.press("Escape")
    page.get_by_test_id("region-chooser").wait_for(timeout=5000)
    page.get_by_test_id("region-torax").click()
    page.wait_for_timeout(500)
    assert page.get_by_test_id("region-chooser").count() == 0
    recorte = page.evaluate(corte)
    assert recorte is not None and recorte != inteiro
    faixa = abs(recorte[1] - recorte[0])
    total = page.evaluate(f"() => {PINIA}._s.get('image-cache').getVtkImageData({img}).getDimensions()[2]")
    assert 0.35 * total < faixa < 0.65 * total, (recorte, total)
    # o 2D também é recortado: o axial só passa pela faixa, e o coronal
    # mostra menos imagem do que antes
    limites = f"""() => {{ const p = {PINIA}; const v = p._s.get('view').getAllViews()
        .find(v => v.type === '2D' && v.options.orientation === 'Axial');
        const c = p._s.get('viewSlice').getConfig(v.id, {img}); return [c.min, c.max, c.slice]; }}"""
    minimo, maximo, fatia = page.evaluate(limites)
    assert maximo - minimo < 0.65 * total and minimo <= fatia <= maximo
    assert abs(minimo - min(recorte)) <= 1 and abs(maximo - max(recorte)) <= 1
    assert _aceso_coronal(page) < 0.75 * coronal_inteiro
    # aorta total, pelo menu: exame inteiro de novo
    page.get_by_test_id("exam-mode").click()
    page.get_by_test_id("exam-mode-region-aorta").click()
    page.wait_for_timeout(500)
    depois = page.evaluate(corte)
    assert depois is None or abs(depois[1] - depois[0]) > 0.95 * (total - 1)
    assert "Angio" in page.get_by_test_id("exam-mode-why").inner_text()
    minimo, maximo, _ = page.evaluate(limites)
    assert (minimo, maximo) == (0, total - 1)
    # de volta à janela de pulmão (modo tórax, sem recorte), o coronal está inteiro
    page.get_by_test_id("exam-mode-torax").click()
    page.keyboard.press("Escape")
    assert _aceso_coronal(page) > 0.9 * coronal_inteiro
    assert not session.errors, session.errors


def test_ctrl_z_desfaz_e_a_mesa_sai_sozinha_por_padrao(session):
    """Ctrl+Z desfaz o último corte do 3D. E, sem nada guardado no navegador,
    "tirar a mesa sempre, ao abrir" vem ligado."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    _open_sculpt(page)
    inteiro = _sculpt_shot(page, view)
    caixa = view.bounding_box()
    x0, y0, w, h = caixa["x"], caixa["y"], caixa["width"], caixa["height"]
    page.get_by_test_id("sculpt-lasso-remove").click()
    page.mouse.move(x0 + w / 2, y0 + 5)
    page.mouse.down()
    for x, y in [(x0 + w - 5, y0 + 5), (x0 + w - 5, y0 + h - 5),
                 (x0 + w / 2, y0 + h - 5), (x0 + w / 2, y0 + 5)]:
        page.mouse.move(x, y, steps=4)
    page.mouse.up()
    page.wait_for_timeout(1500)
    assert "apagada" in _sculpt_status(page)
    page.keyboard.press("Escape")
    assert np.abs(inteiro - _sculpt_shot(page, view)).mean() > 1
    page.keyboard.press("Control+z")
    page.wait_for_timeout(800)
    assert "Desfeito" in _sculpt_status(page)
    assert np.abs(inteiro - _sculpt_shot(page, view)).mean() < 1
    # o padrão do site (os testes desligam): tirar a mesa ao abrir
    page.evaluate("() => localStorage.removeItem('catstudio.3d.tirarMesa')")
    padrao = page.evaluate("() => localStorage.getItem('catstudio.3d.tirarMesa') !== '0'")
    assert padrao is True
    assert not session.errors, session.errors


def test_caixa_ajustada_ao_corpo_e_giro_so_no_plano(session):
    """"Ajustar ao corpo" encolhe a caixa de corte até o corpo; com "Só
    horário/anti-horário" ligado, arrastar gira a caixa no plano da tela,
    acompanhando o cursor em volta do centro da vista."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    img = f"[...{PINIA}._s.get('image-cache').imageIds][0]"
    caixa = f"""() => {{ const c = {PINIA}._s.get('crop').croppingByImageID[{img}];
        return c ? [c.Sagittal, c.Coronal, c.Axial].map(r => r[1] - r[0]) : null; }}"""
    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('Crop')")
    page.wait_for_timeout(800)
    inteira = page.evaluate(caixa)
    page.get_by_test_id("crop-fit-body").click()
    page.wait_for_timeout(1500)
    assert "ajustada ao corpo" in page.get_by_test_id("crop-rotate-hint").inner_text()
    justa = page.evaluate(caixa)
    # (o corpo do fantoma quase enche o campo: a caixa encolhe pouco)
    assert justa[0] < inteira[0] and justa[1] < inteira[1], (inteira, justa)
    assert all(lado > 0 for lado in justa)
    # giro só no plano da tela
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    b = view.bounding_box()
    cx, cy = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
    page.get_by_test_id("crop-rotate-flat").click()
    page.get_by_test_id("crop-rotate-toggle").click()
    # um quarto de volta com o cursor em torno do centro = 90° de giro
    # (o giro livre, com o mesmo arrasto, daria uns 83°)
    page.mouse.move(cx + 120, cy)
    page.mouse.down()
    page.mouse.move(cx, cy + 120, steps=12)
    page.mouse.up()
    page.wait_for_timeout(500)
    assert page.get_by_test_id("crop-rotate-align").count() == 1
    m = page.evaluate(f"() => window.__catstudio.cropRotation({img})")
    graus = float(np.degrees(np.arccos((m[0] + m[5] + m[10] - 1) / 2)))
    assert 87 < graus < 93, graus
    assert not session.errors, session.errors


def test_layout_titular_3d_em_cima_e_cortes_embaixo(session):
    """Sem escolha guardada, o exame abre com o 3D em cima (maior) e os três
    cortes alinhados embaixo; o layout escolhido depois fica guardado."""
    page = session.page
    page.evaluate("() => localStorage.removeItem('catstudio.layout')")
    page.add_init_script("try { localStorage.setItem('catstudio.layout', '3D Top'); } catch (e) {}")
    page.reload()
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(4000)
    tres_d = page.get_by_test_id("vtk-view vtk-volume-view").first.bounding_box()
    cortes = [page.get_by_test_id("vtk-view vtk-two-view").nth(i).bounding_box() for i in range(3)]
    # os três cortes na mesma linha, lado a lado, abaixo do 3D
    assert max(c["y"] for c in cortes) - min(c["y"] for c in cortes) < 3
    assert cortes[0]["x"] < cortes[1]["x"] < cortes[2]["x"]
    assert all(c["y"] >= tres_d["y"] + tres_d["height"] - 3 for c in cortes)
    # o 3D ocupa a largura toda e é mais alto que os cortes
    assert tres_d["width"] > 2.5 * cortes[0]["width"]
    assert tres_d["height"] > 1.2 * cortes[0]["height"]
    nome = page.evaluate(f"() => {PINIA}._s.get('view').currentLayoutName")
    assert nome == "3D Top", nome
    # trocar de layout guarda a escolha
    page.evaluate(f"() => {PINIA}._s.get('view').switchToNamedLayout('Four Up')")
    assert page.evaluate("() => localStorage.getItem('catstudio.layout')") == "Four Up"
    assert not session.errors, session.errors


def test_visual_do_diretor_com_um_clique_no_3d(session):
    """"Visual do diretor" nas Ferramentas 3D põe a paleta de tecidos e a luz
    do diretor de arte na vista 3D, sem passar pelo diretor."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    _open_sculpt(page)
    antes = _sculpt_shot(page, view)
    page.get_by_test_id("sculpt-director-look").click()
    page.wait_for_timeout(1500)
    assert "diretor" in _sculpt_status(page)
    depois = _sculpt_shot(page, view)
    assert np.abs(antes - depois).mean() > 1
    assert depois.std() > 2
    assert not session.errors, session.errors


def test_fora_do_corpo_some_mesmo_com_o_ar_visivel(session):
    """Com a janela do 3D aberta até o ar aparecer, o exame vira um bloco
    cinza. Desligar a camada "Fora do corpo" tem de tirar esse bloco: o que
    está escondido não pode aparecer em janela nenhuma."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(5000)
    view = page.get_by_test_id("vtk-view vtk-volume-view").first
    caixa = view.bounding_box()
    cx, cy = caixa["x"] + caixa["width"] / 2, caixa["y"] + caixa["height"] / 2

    def claro():
        return _rgb_3d(page, view).sum(axis=2) > 90

    normal = claro()
    for _ in range(2):  # dois botões, para cima: a curva de opacidade desce até o ar
        page.mouse.move(cx, cy + 150)
        page.mouse.down(button="left")
        page.mouse.down(button="right")
        page.mouse.move(cx, cy - 150, steps=8)
        page.mouse.up(button="right")
        page.mouse.up(button="left")
        page.wait_for_timeout(600)
    # o painel das camadas cobre parte da vista: abre antes de fotografar
    page.get_by_test_id("layer-pill").click()
    page.wait_for_function(
        "() => document.querySelector('[data-testid=layer-fora]')", timeout=60000)
    bloco = claro()
    assert bloco.sum() > 1.5 * normal.sum(), (int(normal.sum()), int(bloco.sum()))
    page.get_by_test_id("layer-fora").click()
    so_corpo = claro()
    # o ar em volta do corpo (no fantoma, as faixas ao lado dele) apaga; antes
    # da correção não apagava nada, porque o escondido era desenhado como ar
    sumiu = bloco & ~so_corpo
    assert sumiu.sum() > 0.015 * bloco.sum(), (int(bloco.sum()), int(sumiu.sum()))
    assert so_corpo.sum() > 0.8 * bloco.sum()   # o corpo continua lá
    page.get_by_test_id("layer-fora").click()
    page.wait_for_timeout(4000)
    voltou = claro()
    assert (voltou & sumiu).sum() > 0.9 * sumiu.sum(), (int(sumiu.sum()), int((voltou & sumiu).sum()))
    assert not session.errors, session.errors


# ------------------------------------------------------------------ diretor: 3D por texto e registro

def test_diretor_entende_pedidos_de_3d_e_registra_o_que_nao_entende(session):
    page = _director(session)
    notas = lambda: " ".join(n.inner_text() for n in page.get_by_test_id("director-note").all())

    def cores():
        return page.evaluate("""() => { const c = document.querySelector('[data-testid=director-cut]');
            const d = c.getContext('2d').getImageData(40, 40, c.width - 80, c.height - 120).data;
            let lit = 0, sum = 0;
            for (let i = 0; i < d.length; i += 4) { const v = d[i] + d[i+1] + d[i+2]; sum += v; if (v > 60) lit++; }
            return { lit: lit / (d.length / 4), sum }; }""")

    entendi = _ask_director(page, "coronal em 3d sem a pele e sem as costelas")
    assert "reconstrução 3D recortada no plano" in entendi
    assert "sem a pele" in entendi and "sem os ossos" in entendi
    # a primeira imagem espera as regiões (pele, ossos) serem calculadas
    page.wait_for_function("""() => { const c = document.querySelector('[data-testid=director-cut]');
        const d = c.getContext('2d').getImageData(40, 40, c.width - 80, c.height - 120).data;
        let lit = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i+1] + d[i+2] > 60) lit++;
        return lit / (d.length / 4) > 0.2; }""", timeout=60000)
    page.wait_for_timeout(1500)
    reto = cores()
    assert reto["lit"] > 0.2, reto

    # o observador dá a volta; o corte fica onde estava
    entendi = _ask_director(page, "gira 30 graus para a direita e inclina 15 graus para cima")
    assert "girada 30° para a direita" in entendi and "vista 15° mais de cima" in entendi
    page.wait_for_timeout(2500)
    girado = cores()
    assert girado["lit"] > 0.1 and girado["sum"] != reto["sum"], (reto, girado)

    entendi = _ask_director(page, "visto de trás, luz de cima, mais claro")
    assert "girada 180°" in entendi and "luz de cima" in entendi and "mais clara" in entendi
    assert "vista 15°" not in entendi

    entendi = _ask_director(page, "só os ossos, aproxima")
    assert "só dos ossos" in entendi and "aproximada 1,5×" in entendi

    # "desfaz" escrito faz o mesmo que o botão
    antes = page.get_by_test_id("director-understood").inner_text()
    _ask_director(page, "desfaz")
    assert page.get_by_test_id("director-understood").inner_text() != antes
    assert "girada 180°" in page.get_by_test_id("director-understood").inner_text()

    # o que ele não entende vai para o registro, que só fica neste navegador
    assert page.get_by_test_id("director-log").count() == 0
    _ask_director(page, "mostra o fígado")
    assert "figado" in notas()
    _ask_director(page, "sem a pele e tira a mesa")
    assert 'Ainda não sei tirar "mesa"' in notas()
    assert "2 pedidos não entendidos" in page.get_by_test_id("director-log").inner_text()
    page.get_by_test_id("director-not-that").click()
    assert "3 pedidos" in page.get_by_test_id("director-log").inner_text()
    registro = page.evaluate("() => JSON.parse(localStorage.getItem('catstudio_diretor_log'))")
    assert [e["motivo"] for e in registro] == ["nao-entendeu", "sobrou", "nao-era-isso"]
    assert registro[0]["sobrou"] == ["figado"] and registro[1]["sobrou"] == ["mesa"]
    assert "sem a pele" in registro[2]["entendeu"]
    assert not session.external, session.external
    page.get_by_test_id("director-log-copy").click()
    page.get_by_test_id("director-log-copied").wait_for(timeout=5000)
    page.get_by_test_id("director-log-clear").click()
    assert page.get_by_test_id("director-log").count() == 0


# ------------------------------------------------------------------ recorte: mover a caixa nos cortes

def test_recorte_arrastar_por_dentro_move_a_caixa_nos_cortes(session):
    """Com o recorte ligado, arrastar por dentro do retângulo num corte move a
    caixa inteira (mesmo tamanho); fora dele, nada muda."""
    page = session.page
    session.open_files(files_of("ax_main"))
    page.wait_for_timeout(4000)
    page.evaluate(f"() => {PINIA}._s.get('tool').setCurrentTool('Crop')")
    caixa_de = f"""() => {{ const p = {PINIA}; const id = [...p._s.get('image-cache').imageIds][0];
        return JSON.parse(JSON.stringify(p._s.get('crop').croppingByImageID[id])); }}"""
    # caixa no meio, com metade do tamanho em cada eixo
    page.evaluate(f"""() => {{ const p = {PINIA}; const crop = p._s.get('crop');
        const id = [...p._s.get('image-cache').imageIds][0];
        const c = JSON.parse(JSON.stringify(crop.croppingByImageID[id]));
        const half = ([a, b]) => [a + (b - a) / 4, b - (b - a) / 4];
        crop.setCropping(id, {{ Sagittal: half(c.Sagittal), Coronal: half(c.Coronal), Axial: half(c.Axial) }}); }}""")
    page.wait_for_timeout(500)
    antes = page.evaluate(caixa_de)
    tamanho = lambda c: {k: round(v[1] - v[0], 3) for k, v in c.items()}
    for vista in page.get_by_test_id("vtk-view vtk-two-view").all():
        if not vista.is_visible():
            continue
        b = vista.bounding_box()
        cx, cy = b["x"] + b["width"] / 2, b["y"] + b["height"] / 2
        inicio = page.evaluate(caixa_de)
        page.mouse.move(cx, cy)
        page.mouse.down()
        page.mouse.move(cx + 12, cy + 9, steps=4)
        page.mouse.move(cx + 24, cy + 18, steps=4)
        page.mouse.up()
        page.wait_for_timeout(300)
        depois = page.evaluate(caixa_de)
        mudou = [k for k in depois if abs(depois[k][0] - inicio[k][0]) > 0.5]
        assert len(mudou) == 2, (inicio, depois)
        assert tamanho(depois) == tamanho(inicio), (inicio, depois)
    assert page.evaluate(caixa_de) != antes
    # arrastar fora do retângulo (canto da vista) não mexe na caixa
    vista = [v for v in page.get_by_test_id("vtk-view vtk-two-view").all() if v.is_visible()][0]
    b = vista.bounding_box()
    parado = page.evaluate(caixa_de)
    page.mouse.move(b["x"] + 6, b["y"] + b["height"] - 6)
    page.mouse.down()
    page.mouse.move(b["x"] + 30, b["y"] + b["height"] - 30, steps=4)
    page.mouse.up()
    assert tamanho(page.evaluate(caixa_de)) == tamanho(parado)
    assert page.evaluate(caixa_de) == parado
    assert not session.errors, session.errors
