export const controlDefaults = { activate: 'KeyQ', interact: 'KeyE', view: 'KeyV' } as const;
export type SharedControl = keyof typeof controlDefaults;
export type ControlBindings = Record<SharedControl, string>;

// These keys are unused by the fixed movement, combat and ability shortcuts.
export const alternateControlKeys = ['KeyI', 'KeyU', 'Comma', 'Period', 'Semicolon', 'Quote', 'Minus', 'Equal'] as const;

const labels: Record<string, string> = {
  Comma: ',', Period: '.', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=',
};
const actions = Object.keys(controlDefaults) as SharedControl[];

export function controlKeyLabel(code: string): string {
  return labels[code] ?? code.replace(/^Key/, '');
}

export function parseControlBindings(value: Partial<ControlBindings> | undefined): ControlBindings {
  const result: ControlBindings = { ...controlDefaults };
  const used = new Set<string>();
  for (const action of actions) {
    const candidate = value?.[action];
    if (candidate && alternateControlKeys.some((key) => key === candidate) && !used.has(candidate)) {
      result[action] = candidate;
      used.add(candidate);
    }
  }
  return result;
}

export function logicalKey(code: string, bindings: ControlBindings): string {
  for (const action of actions) {
    if (code === bindings[action]) return controlDefaults[action];
    if (code === controlDefaults[action]) return '';
  }
  return code;
}

export function controlCopy(text: string, bindings: ControlBindings): string {
  return text.replace(/\b([QEV])\b/g, (key) =>
    controlKeyLabel(bindings[key === 'Q' ? 'activate' : key === 'E' ? 'interact' : 'view']));
}
