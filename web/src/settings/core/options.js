// @ts-check
// 选择行的选项。现在的值不在选项里（旧值、别处填的、列表还没列全）时，补上它自己：少了它，下拉会停在第一项上，
// 等于把别的值当成现在的值给人看。
/**
 * @template {{ value: unknown, label: string }} O
 * @param {O[]} options @param {unknown} value @param {string} [shown] 这个值写成的字，没有就照值写
 * @returns {(O | { value: unknown, label: string })[]}
 */
export function listed(options, value, shown = '') {
  if (options.some((o) => o.value === value)) return options;
  return [{ value, label: shown || (value === undefined || value === null || value === '' ? '—' : String(value)) }, ...options];
}
