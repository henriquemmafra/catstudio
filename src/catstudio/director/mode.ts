/**
 * CatStudio — estado do diretor de arte (aberto/fechado), separado do
 * componente para a barra de ferramentas poder abri-lo.
 */
import { reactive } from 'vue';

export const directorMode = reactive({ open: false });

/** Pedidos de exemplo, para começar com um clique. */
export const EXAMPLES = [
  'Sagital na linha hemiclavicular esquerda, partes moles',
  'Coronal na linha axilar média, MIP de 20 mm, janela de pulmão',
  'Axial no ápice pulmonar, janela de pulmão',
  'Sagital na linha média, em 3D',
  'Só o coração, visto de trás',
  'Coronal em 3D sem a pele e sem as costelas, gira 30 graus para a direita',
];
