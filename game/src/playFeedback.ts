export type NoticeKind = 'warning' | 'world' | 'confirmation';

const priorities: Record<NoticeKind, number> = { confirmation: 0, world: 1, warning: 2 };
const durations: Record<NoticeKind, number> = { confirmation: 1700, world: 2400, warning: 1900 };

/** One live announcement. Repeated attempts never extend the active announcement. */
export class PlayNotices {
  private readonly recent = new Map<string, number>();
  private active?: { text: string; kind: NoticeKind; until: number };
  private timer = 0;

  constructor(private readonly element: HTMLElement, private readonly announcement?: HTMLElement) {}

  public show(text: string, kind: NoticeKind, now = performance.now()): void {
    if (!text || (this.recent.get(text) ?? -Infinity) > now) return;
    if (this.active && this.active.until > now) {
      if (priorities[this.active.kind] >= priorities[kind]) return;
    }
    if (this.recent.size >= 32) this.recent.delete(this.recent.keys().next().value!);
    this.recent.set(text, now + 3200);
    this.active = { text, kind, until: now + durations[kind] };
    this.element.dataset.kind = kind;
    this.element.hidden = false;
    this.element.textContent = text;
    if (this.announcement) this.announcement.textContent = text;
    window.clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.clear(), durations[kind]);
  }

  public clear(): void {
    window.clearTimeout(this.timer);
    this.active = undefined;
    this.element.hidden = true;
    this.element.textContent = '';
    if (this.announcement) this.announcement.textContent = '';
  }
}

export function playerFeedback(raw: string): string {
  const text = raw.trim();
  if (!text) return '';
  if (text === text.toUpperCase() && /[A-Z]{2}/.test(text)) {
    return text[0] + text.slice(1).toLowerCase().replace(/\b([qabxz])\b/g, (_, key: string) => key.toUpperCase());
  }
  return text;
}

export function updateText(element: HTMLElement, value: string): void {
  if (element.textContent !== value) element.textContent = value;
}
