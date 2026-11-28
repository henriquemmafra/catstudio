export type LayoutDirection = 'row' | 'column';

export type LayoutItem =
  | {
      type: 'slot';
      slotIndex: number;
    }
  | ({
      type: 'layout';
    } & Layout);

export type Layout = {
  direction: LayoutDirection;
  items: ReadonlyArray<LayoutItem>;
  /** CatStudio: peso de cada item no espaço (sem isto, partes iguais) */
  sizes?: ReadonlyArray<number>;
};
