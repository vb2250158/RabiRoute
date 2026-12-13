import { inject, provide, type ComputedRef, type InjectionKey, type Ref } from "vue";
import type { DesktopPetLibraryConfig, DesktopPetLibraryState } from "../../../../../../ribiwebgui/src/desktopPetLibrary";

/** What every slot, timing control and library card needs from the studio that owns the config. */
export type PetStudioContext = {
  config: Ref<DesktopPetLibraryConfig>;
  states: Ref<Record<string, DesktopPetLibraryState>>;
  resolve: (asset: string) => string;
  activeId: ComputedRef<string>;
  rouletteId: Ref<string>;
  nameOf: (id: string) => string;
  drop: (key: string, id: string, index: number) => void;
  remove: (key: string, id: string) => void;
  move: (key: string, from: number, to: number) => void;
  preview: (id: string) => void;
  leave: () => void;
  pin: (id: string) => void;
  setRandomUnit: (key: string, unit: string) => void;
  setRandomBound: (key: string, bound: "min" | "max", value: number | null) => void;
};

const petStudioKey: InjectionKey<PetStudioContext> = Symbol("pet-studio");

export function providePetStudio(context: PetStudioContext): PetStudioContext {
  provide(petStudioKey, context);
  return context;
}

export function usePetStudio(): PetStudioContext {
  const context = inject(petStudioKey);
  if (!context) throw new Error("Pet studio context is missing.");
  return context;
}
