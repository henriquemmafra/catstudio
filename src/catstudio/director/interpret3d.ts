/**
 * CatStudio — diretor de arte: a parte do interpretador local que cuida da
 * reconstrução 3D (o que tirar, que órgão isolar, de onde olhar, luz,
 * aproximação) e das palavras do pedido que nenhuma regra usou.
 */
import { normalize, type Draft } from '@/src/catstudio/director/draft';
import {
  BRIGHTNESS_LIMITS,
  DEFAULT_DEPTH,
  TILT_LIMITS,
  ZOOM_LIMITS,
  wrapTurn,
  type PlaneName,
  type Recipe,
} from '@/src/catstudio/director/recipe';

const SHOW_ALL =
  /corpo (todo|inteiro)|mostra(r)? tudo|tira(r)? (o )?isolamento|sem isolar|tudo de volta|volta(r)? tudo/;

const ONLY =
  '(?:\\bso|apenas|somente|unicamente|isol\\w*|destac\\w*)\\s+(?:o\\s+|os\\s+|a\\s+|as\\s+)?';
const RECON =
  '(?:\\b3 ?d|reconstru\\w*|volume)\\s+(?:so\\s+)?(?:do\\s+|dos\\s+|da\\s+|das\\s+|de\\s+)';
const ORGANS: Array<[string, Recipe['isolar']]> = [
  ['pulm\\w*', 'pulmoes'],
  ['corac\\w*|cardi\\w*', 'coracao'],
  ['oss\\w*|esquelet\\w*|costel\\w*|arcabouc\\w*|gradil\\w*', 'osso'],
  ['vasos?\\b|arteri\\w*|aorta|vascula\\w*|arvore arterial', 'vasos'],
];

/** Órgão pedido sozinho ("só o coração", "3D dos ossos", "pulmões isolados"). */
function findIsolation(t: string): Recipe['isolar'] | null {
  if (/pulmo(?:es|ao) isolad|arvore (?:bronquica|vascular)/.test(t))
    return 'pulmoes';
  if (/coracao isolad/.test(t)) return 'coracao';
  if (/\besqueleto\b/.test(t) && !NO_BONE.test(t)) return 'osso';
  const hit = ORGANS.find(([organ]) =>
    new RegExp(`(?:${ONLY}|${RECON})(?:${organ})`).test(t)
  );
  return hit ? hit[1] : null;
}

const SKIN =
  '(?:a\\s+|o\\s+)?(?:pele|gordura|tecido subcutane\\w*|subcutane\\w*)';
const REMOVE =
  '(?:remov\\w*|retir\\w*|tir(?:a|e|ar|ando)|sem|escond\\w*|ocult\\w*|apag\\w*|exclu\\w*|elimin\\w*|some com|sum(?:a|ir) com)';
const RESTORE =
  '(?:com|volt\\w*|mostr\\w*|recoloc\\w*|devolv\\w*|repo\\w*|ponh\\w*|coloc\\w*|exib\\w*|traz\\w*)';
const NO_SKIN = new RegExp(`\\b${REMOVE}\\s+${SKIN}|descasc`);
const WITH_SKIN = new RegExp(`\\b${RESTORE}\\s+(?:de volta\\s+)?${SKIN}`);
const BONE =
  '(?:a\\s+|o\\s+|as\\s+|os\\s+)?(?:oss\\w*|costel\\w*|esquelet\\w*|coluna|arcabouc\\w*|gradil\\w*|esterno|caixa toracica)';
const NO_BONE = new RegExp(`\\b${REMOVE}\\s+${BONE}`);
const WITH_BONE = new RegExp(`\\b${RESTORE}\\s+(?:de volta\\s+)?${BONE}`);
/** "tira o fígado": pedido de tirar algo que o diretor ainda não sabe tirar. */
const REMOVE_OTHER = new RegExp(
  `\\b${REMOVE}\\s+(?:a\\s+|o\\s+|as\\s+|os\\s+)?([a-z]{4,})`,
  'g'
);
const REMOVABLE =
  /^(pele|gordura|tecido|subcutane|oss|costel|esquelet|coluna|arcabouc|gradil|esterno|caixa|isolamento|zoom|giro|ajust|corrig|alinh|isolar)/;

/** Regra de 3D: muda o campo e anota que foi o texto que decidiu. */
function force<K extends keyof Recipe>(draft: Draft, key: K, value: Recipe[K]) {
  draft.recipe[key] = value;
  draft.forced[key] = value;
  draft.understood = true;
}

/** Quem pede algo que só existe no 3D quer a reconstrução 3D. */
function need3d(draft: Draft) {
  const { recipe } = draft;
  if (recipe.projecao === '3d') return;
  force(draft, 'espessura', DEFAULT_DEPTH);
  force(draft, 'projecao', '3d');
}

/** Pele, gordura subcutânea e ossos fora (ou de volta) na reconstrução 3D. */
function applyRemovals(draft: Draft) {
  const { t } = draft;
  if (NO_SKIN.test(t)) {
    need3d(draft);
    force(draft, 'retirar', 'pele');
  } else if (WITH_SKIN.test(t)) force(draft, 'retirar', 'nada');
  if (NO_BONE.test(t)) {
    need3d(draft);
    force(draft, 'semOsso', true);
    if (draft.recipe.isolar === 'osso') force(draft, 'isolar', 'nada');
  } else if (WITH_BONE.test(t)) force(draft, 'semOsso', false);
  [...t.matchAll(REMOVE_OTHER)].forEach((m) => {
    if (!REMOVABLE.test(m[1]))
      draft.notes.push(
        `Ainda não sei tirar "${m[1]}": por enquanto tiro a pele e os ossos, ou mostro só pulmões, coração, ossos ou vasos.`
      );
  });
}

/** Órgão isolado no 3D, ou tudo de volta. */
function applyIsolation(draft: Draft) {
  const organ = findIsolation(draft.t);
  if (organ) {
    need3d(draft);
    force(draft, 'isolar', organ);
    if (organ === 'pulmoes') draft.recipe.janela = 'pulmao';
    if (organ === 'osso') force(draft, 'semOsso', false);
  } else if (SHOW_ALL.test(draft.t)) {
    force(draft, 'isolar', 'nada');
    force(draft, 'retirar', 'nada');
    force(draft, 'semOsso', false);
  }
}

const TO = '(?:para\\s+|pra\\s+|pro\\s+|a\\s+)?(?:a\\s+|o\\s+)?';
const TURN = new RegExp(
  `\\b(?:gir\\w*|rod(?:a|e|ar|ando)|rotacion\\w*|vir(?:a|e|ar|ando))\\s+(?:a imagem\\s+|o corpo\\s+|o paciente\\s+|a camera\\s+|o 3d\\s+|mais\\s+|um pouco\\s+)*(?:(\\d+)\\s*(?:graus?|°|o\\b)?\\s*)?(?:mais\\s+)?${TO}(esquerda|direita|cima|baixo)?`
);
const TILT = new RegExp(
  `\\binclin\\w*\\s+(?:a imagem\\s+|o corpo\\s+|a camera\\s+|mais\\s+|um pouco\\s+)*(?:(\\d+)\\s*(?:graus?|°)?\\s*)?${TO}(cima|baixo|frente|tras)?`
);
const DEGREES = new RegExp(
  `(\\d+)\\s*(?:graus?|°)\\s+${TO}(esquerda|direita|cima|baixo)`
);
const SEEN =
  '(?:vista|visao|visto|vist[ao]s|olhando|olhar|vendo|ver|camera|angulo|incidencia)\\s+(?:de\\s+|do\\s+|da\\s+|pel[ao]\\s+|por\\s+)?';

interface View {
  plano: PlaneName;
  giro: number;
}

const seen = (words: string) => `${SEEN}(?:${words})`;

/** Vistas nomeadas, na ordem de prioridade: de onde se olha o corpo. */
const VIEWS: Array<[RegExp, View]> = [
  [/obliqua anterior esquerda|\boae\b/, { plano: 'coronal', giro: 45 }],
  [/obliqua anterior direita|\boad\b/, { plano: 'coronal', giro: -45 }],
  [/obliqua posterior esquerda|\bope\b/, { plano: 'coronal', giro: 135 }],
  [/obliqua posterior direita|\bopd\b/, { plano: 'coronal', giro: -135 }],
  [
    new RegExp(
      `${seen('posterior|tras|costas|dorsal')}|\\bde costas\\b|\\bpor tras\\b|\\bpelas costas\\b`
    ),
    { plano: 'coronal', giro: 180 },
  ],
  [
    new RegExp(
      `${seen('anterior|frente|frontal|ventral')}|\\bde frente\\b|\\bpela frente\\b`
    ),
    { plano: 'coronal', giro: 0 },
  ],
  [
    new RegExp(
      `${seen('(?:lado |lateral |perfil )?esquerd[ao]')}|(?:lateral|perfil|lado) esquerd[ao]|pela esquerda`
    ),
    { plano: 'sagital', giro: 0 },
  ],
  [
    new RegExp(
      `${seen('(?:lado |lateral |perfil )?direit[ao]')}|(?:lateral|perfil|lado) direit[ao]|pela direita`
    ),
    { plano: 'sagital', giro: 180 },
  ],
  [
    new RegExp(`${seen('cima|superior|cranial|alto')}|\\bde cima\\b(?! para)`),
    { plano: 'axial', giro: 180 },
  ],
  [
    new RegExp(`${seen('baixo|inferior|caudal')}|\\bde baixo\\b(?! para)`),
    { plano: 'axial', giro: 0 },
  ],
  [
    new RegExp(`${seen('perfil|lado|lateral')}|\\bde perfil\\b|\\bde lado\\b`),
    { plano: 'sagital', giro: 0 },
  ],
];

const RESET_CAMERA =
  /sem gir|desgir|desvir|camera (padrao|normal|inicial)|reset\w* (a |o )?(camera|giro|vista)|volt\w* (a |o )?(camera|giro)|sem inclin/;

/** Vista nomeada ("visto de trás"), ou a câmera de volta ao padrão. */
function applyView(draft: Draft, t: string): boolean {
  if (RESET_CAMERA.test(t)) {
    force(draft, 'giro', 0);
    force(draft, 'inclinacao', 0);
    return false;
  }
  const view = VIEWS.find(([words]) => words.test(t))?.[1];
  if (!view) return false;
  // "de frente" num corte comum não pede 3D: no máximo troca o plano
  if (view.giro !== 0) need3d(draft);
  draft.understood = true;
  if (view.plano !== draft.recipe.plano) {
    force(draft, 'plano', view.plano);
    force(draft, 'referencia', 'centro');
    force(draft, 'deslocamento', 0);
  }
  if (draft.recipe.projecao !== '3d') return true;
  force(draft, 'giro', view.giro);
  force(draft, 'inclinacao', 0);
  return true;
}

const UP_DOWN: Record<string, number> = {
  cima: 1,
  frente: 1,
  baixo: -1,
  tras: -1,
};

/** Gira (ou inclina) o observador `amount` graus para o lado dito. */
function move(draft: Draft, amount: number, where: string | undefined) {
  const { recipe } = draft;
  need3d(draft);
  const tilt = UP_DOWN[where ?? ''];
  if (tilt)
    force(
      draft,
      'inclinacao',
      within(recipe.inclinacao + tilt * amount, TILT_LIMITS)
    );
  else
    force(
      draft,
      'giro',
      wrapTurn(recipe.giro + (where === 'esquerda' ? -1 : 1) * amount)
    );
}

/** "gira" com ângulo ou lado; sozinho, 30° (a não ser que nomeie uma vista). */
function applyTurnVerb(draft: Draft, turn: RegExpMatchArray, named: boolean) {
  const bare = !turn[1] && !turn[2];
  if (bare && (named || !/\b(?:gir|rotacion)\w*/.test(turn[0]))) return;
  move(draft, parseFloat(turn[1] ?? '30'), turn[2]);
}

/** "gira 30 graus para a direita", "inclina para cima", "15 graus à esquerda". */
function applyTurn(draft: Draft, t: string, named: boolean) {
  const turn = `${t} `.match(TURN);
  const tilt = t.match(TILT);
  const loose = turn || tilt ? null : t.match(DEGREES);
  if (turn) applyTurnVerb(draft, turn, named);
  if (loose) move(draft, parseFloat(loose[1]), loose[2]);
  if (tilt) move(draft, parseFloat(tilt[1] ?? '20'), tilt[2] ?? 'cima');
}

/** O observador dá a volta no corpo: vistas nomeadas, girar, inclinar. */
function applyCamera(draft: Draft) {
  // "luz de cima" não é vista de cima
  const t = draft.t
    .replace(LIGHT_FROM, ' ')
    .replace(/ilumin\w*\s+(?:de|da|do|pela|por)\s+\w+/, ' ');
  applyTurn(draft, t, applyView(draft, t));
}

const LIGHT_FROM =
  /(?:luz|iluminacao|ilumin\w*|sombra)\s+(?:vind[ao]\s+|que vem\s+)?(?:de\s+|da\s+|do\s+|pel[ao]\s+|por\s+)?(cima|alto|baixo|esquerda|direita|frente|frontal|padrao|normal)/;
const LIGHT_WORD: Record<string, Recipe['luz']> = {
  cima: 'cima',
  alto: 'cima',
  baixo: 'baixo',
  esquerda: 'esquerda',
  direita: 'direita',
  frente: 'frente',
  frontal: 'frente',
  padrao: 'padrao',
  normal: 'padrao',
};
const BRIGHTER =
  /mais clar|mais brilh|clare\w*|aument\w* (o |a )?(brilho|luz)|mais luz|mais iluminad/;
const DARKER =
  /mais escur|escurec\w*|menos luz|menos brilh|diminu\w* (o |a )?(brilho|luz)|reduz\w* (o |a )?(brilho|luz)/;
const ZOOM_TO = /zoom\s*(?:de\s+|em\s+)?(\d+(?:[.,]\d+)?)\s*(?:x|vezes)?/;
const ZOOM_IN =
  /aproxim\w*|\bzoom\b|mais perto|ampli\w*|aument\w* (a imagem|o zoom)|cheg\w* mais|close/;
const ZOOM_OUT =
  /afast\w*|zoom out|mais longe|menos zoom|(?:reduz|diminu)\w* (a imagem|o zoom)/;
const ZOOM_OFF =
  /sem zoom|tir\w* (o )?zoom|campo inteiro|enquadr\w* tudo|zoom normal/;

const within = (value: number, [low, high]: readonly [number, number]) =>
  Math.min(high, Math.max(low, value));

/** Luz, brilho e aproximação. */
function applyLightAndZoom(draft: Draft) {
  const { t, recipe } = draft;
  const from = t.match(LIGHT_FROM);
  if (from) {
    need3d(draft);
    force(draft, 'luz', LIGHT_WORD[from[1]]);
  }
  if (/brilho (normal|padrao)/.test(t)) force(draft, 'brilho', 1);
  else if (BRIGHTER.test(t)) {
    need3d(draft);
    force(draft, 'brilho', within(recipe.brilho * 1.25, BRIGHTNESS_LIMITS));
  } else if (DARKER.test(t)) {
    need3d(draft);
    force(draft, 'brilho', within(recipe.brilho / 1.25, BRIGHTNESS_LIMITS));
  }
  const to = t.match(ZOOM_TO);
  if (ZOOM_OFF.test(t)) force(draft, 'zoom', 1);
  else if (to)
    force(
      draft,
      'zoom',
      within(parseFloat(to[1].replace(',', '.')), ZOOM_LIMITS)
    );
  else if (ZOOM_OUT.test(t))
    force(draft, 'zoom', within(recipe.zoom / 1.5, ZOOM_LIMITS));
  else if (ZOOM_IN.test(t))
    force(draft, 'zoom', within(recipe.zoom * 1.5, ZOOM_LIMITS));
}

/**
 * Palavras que alguma regra pode usar, ou que não pedem nada (artigos,
 * "quero", "imagem"). O que sobra do pedido fora daqui o diretor não usou.
 */
const KNOWN = new RegExp(
  `^(?:${[
    // conversa
    'mas|porem|ai|dai|vamos|tent\\w*|precis\\w*|ger[ae]\\w*|cri[ae]\\w*|mont\\w*|desenh\\w*|troc\\w*|mud\\w*|us[ae]\\w*|de novo|vez|oi|ola|obrigad\\w*|ok|certo|beleza|legal|melhor|assim|quero|quer\\w*|gostar\\w*|pode\\w*|faz\\w*|fac\\w*|mostr\\w*|exib\\w*|ver|veja|vej\\w*|deix\\w*|coloc\\w*|ponh\\w*|por|poe|bot\\w*|me|mim|favor|agora|tambem|ainda|entao|depois|novo|nova|novamente|outr\\w*|uma?|uns|umas|que|com|sem|para|pra|pro|pel[ao]s?|n[ao]s?|d[aeo]s?|[ao]s?|em|ao|aos|as|e|ou|so|apenas|somente|unicamente|mais|menos|bem|pouco|muito|bastante|mesm\\w*|esse|essa|este|esta|isso|isto|aqui|ali|la|ate|entre|sobre|como|tipo|igual|fica\\w*|sej\\w*|ser|esta\\w*|tudo|tod[ao]s?|inteir\\w*|complet\\w*',
    // a imagem
    'imag\\w*|cort\\w*|plano|fatia|linha|nivel|altura|regiao|estrutur\\w*|paciente|corpo|exame|tomografia|figura|foto|vista|visao|vist[ao]s?|olh\\w*|vendo|camera|angulo|incidencia|lado|perfil|centro|central|ponto|marcad\\w*',
    'sagita\\w*|coronal|frontal|axial|transvers\\w*|obliqu\\w*|oae|oad|ope|opd',
    'hemi\\w*|medio\\w*|clavicular|para\\w*esternal|parasternal|esternal|media|mediana|axilar|apice|bases?|diafragma|pulm\\w*|toraci\\w*|torax|abdom\\w*',
    'lateral|medial|anterior|posterior|frente|tras|costas|dorsal|ventral|acima|abaixo|cima|baixo|alto|cranial|caudal|superior|inferior|esquerd\\w*|direit\\w*',
    'cm|mm|centimetros?|milimetros?|graus?|vezes|x',
    'reconstru\\w*|tridimensional|volum\\w*|3d|mip|minip|maxima|minima|intensidade|fin[oa]s?|espess\\w*|engross\\w*|afin\\w*|slab|projecao|profundidade',
    'janela|parenquima|mediast\\w*|partes|moles|oss\\w*|ossea|angio\\w*|vascula\\w*|cerebr\\w*|encefal\\w*',
    'hernia|parede|musculo\\w*|aorta|arteri\\w*|vasos?|coronar\\w*|corac\\w*|cardi\\w*|enfisema|nodulo|fratura|costel\\w*|coluna|esterno|cranio|esquelet\\w*|arcabouc\\w*|gradil\\w*|caixa|arvore|bronquica|arterial',
    'fundo|cor|branco|preto|cinza|azul|verde|bege|vinho',
    'ajustad\\w*|alinhad\\w*|endireit\\w*|corrig\\w*|anatomic\\w*|retificad\\w*|reto|aparelho|tomografo|maquina|ajust\\w*|alinh\\w*|original|eixos?',
    'isol\\w*|destac\\w*|remov\\w*|retir\\w*|tir\\w*|escond\\w*|ocult\\w*|apag\\w*|exclu\\w*|elimin\\w*|some|sum\\w*|volt\\w*|recoloc\\w*|devolv\\w*|repo\\w*|traz\\w*|descasc\\w*|pele|gordura|tecido|subcutane\\w*',
    'gir\\w*|rod\\w*|rotacion\\w*|vir\\w*|inclin\\w*|desgir\\w*|desvir\\w*|reset\\w*|padrao|normal|inicial',
    'luz|ilumin\\w*|sombra|vind[ao]|vem|clar\\w*|brilh\\w*|escur\\w*|aument\\w*|diminu\\w*|reduz\\w*',
    'zoom|aproxim\\w*|perto|ampli\\w*|cheg\\w*|close|afast\\w*|longe|out|campo|enquadr\\w*',
  ].join('|')})$`
);

/** Palavras do pedido que nenhuma regra usa (sem repetir). */
export function leftoverWords(text: string): string[] {
  const words = normalize(text).match(/[a-z0-9]+/g) ?? [];
  return [
    ...new Set(
      words.filter((word) => !/^\d+$/.test(word) && !KNOWN.test(word))
    ),
  ];
}

/**
 * O pedido sem o que foi mandado tirar: "sem as costelas" não é um pedido
 * para ver osso, e não deve sugerir a janela de osso.
 */
export const withoutRemovals = (t: string) => t.replace(REMOVE_OTHER, ' ');

/** Todas as regras de 3D, na ordem. */
export function apply3d(draft: Draft) {
  applyIsolation(draft);
  applyRemovals(draft);
  applyCamera(draft);
  applyLightAndZoom(draft);
}
