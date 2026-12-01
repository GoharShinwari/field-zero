import type { AbilityId } from './config';

export function abilityGlyph(id: AbilityId): string {
  const url = new URL(`./assets/field-zero/icons/${id}.svg`, document.baseURI);
  return `<span class="ability-svg" aria-hidden="true" style="--glyph:url('${url.href.replaceAll("'", '%27')}')"></span>`;
}
