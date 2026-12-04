// Match severe abuse inside handles, including inserted punctuation and common substitutions.
const blocked = [
  'nigger', 'nigga', 'negroes', 'faggot', 'dykebitch', 'tranny',
  'kike', 'chink', 'gook', 'wetback', 'beaner', 'sandnigger',
  'coonass', 'nazi', 'hitler', 'whitepower', 'whitepride', 'heilhitler',
  'killalljews', 'killallblacks', 'gasthejews',
  'fuck', 'shit', 'cunt', 'bitch', 'whore'
];
const confusables = {
  '0': 'o', '1': 'i', '2': 'z', '3': 'e', '4': 'a', '5': 's',
  '6': 'g', '7': 't', '8': 'b', '9': 'g', '@': 'a', '$': 's', '!': 'i',
  'а': 'a', 'с': 'c', 'е': 'e', 'і': 'i', 'ј': 'j', 'о': 'o', 'р': 'p',
  'ѕ': 's', 'х': 'x', 'у': 'y', 'к': 'k', 'һ': 'h', 'ԁ': 'd', 'ԝ': 'w',
  'α': 'a', 'ε': 'e', 'ι': 'i', 'ο': 'o', 'κ': 'k', 'ν': 'v', 'χ': 'x',
  'ı': 'i', 'ł': 'l', 'ß': 'ss'
};

function compact(value) {
  return value.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]/gu, '');
}

function variants(value) {
  const plain = value.normalize('NFKD').toLowerCase();
  const folded = [...plain].map(char => confusables[char] ?? char).join('');
  return [compact(plain), compact(folded)];
}

const exact = new Set(['coon', 'spic', 'rape', 'kkk']);

export function createNameFilter(customTerms) {
  const terms = new Set([...blocked, ...customTerms.flatMap(variants)].filter(Boolean));
  return name => {
    if (typeof name !== 'string' || !name.trim() || name.length > 256) return true;
    const forms = variants(name);
    const words = name.normalize('NFKD').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    return [...forms, ...words.flatMap(variants)].some(form => exact.has(form)) ||
      forms.some(form => [...terms].some(term => form.includes(term)));
  };
}
