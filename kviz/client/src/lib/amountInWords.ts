// amountInWords(143000) → 'Сто сорок три тысячи тенге ноль тиын'
// Tests: 0→'Ноль тенге ноль тиын', 1→'Один тенге ноль тиын', 2→'Два тенге ноль тиын',
// 21→'Двадцать один тенге ноль тиын', 1000→'Одна тысяча тенге ноль тиын',
// 2000→'Две тысячи тенге ноль тиын', 143000→'Сто сорок три тысячи тенге ноль тиын',
// 1250000→'Один миллион двести пятьдесят тысяч тенге ноль тиын', 5.5→'Пять тенге пятьдесят тиын'

const HUNDREDS = ['','сто','двести','триста','четыреста','пятьсот','шестьсот','семьсот','восемьсот','девятьсот'];
const TENS     = ['','','двадцать','тридцать','сорок','пятьдесят','шестьдесят','семьдесят','восемьдесят','девяносто'];
const TEENS    = ['десять','одиннадцать','двенадцать','тринадцать','четырнадцать','пятнадцать','шестнадцать','семнадцать','восемнадцать','девятнадцать'];
const UNITS_M  = ['','один','два','три','четыре','пять','шесть','семь','восемь','девять'];
const UNITS_F  = ['','одна','две','три','четыре','пять','шесть','семь','восемь','девять'];

function plural(n: number, one: string, few: string, many: string): string {
  const r = n % 100, r10 = n % 10;
  if (r >= 11 && r <= 19) return many;
  if (r10 === 1) return one;
  if (r10 >= 2 && r10 <= 4) return few;
  return many;
}

function triads(n: number, fem: boolean): string[] {
  const parts: string[] = [];
  const h = Math.floor(n / 100);
  if (h) parts.push(HUNDREDS[h]);
  const rem = n % 100;
  if (rem >= 10 && rem < 20) {
    parts.push(TEENS[rem - 10]);
  } else {
    const t = Math.floor(rem / 10);
    if (t) parts.push(TENS[t]);
    const u = rem % 10;
    if (u) parts.push(fem ? UNITS_F[u] : UNITS_M[u]);
  }
  return parts;
}

function numWords(n: number, fem = false): string {
  if (n === 0) return 'ноль';
  const parts: string[] = [];
  if (n >= 1_000_000_000) {
    const b = Math.floor(n / 1_000_000_000);
    parts.push(...triads(b, false));
    parts.push(plural(b, 'миллиард', 'миллиарда', 'миллиардов'));
    n %= 1_000_000_000;
  }
  if (n >= 1_000_000) {
    const m = Math.floor(n / 1_000_000);
    parts.push(...triads(m, false));
    parts.push(plural(m, 'миллион', 'миллиона', 'миллионов'));
    n %= 1_000_000;
  }
  if (n >= 1_000) {
    const th = Math.floor(n / 1_000);
    parts.push(...triads(th, true)); // тысяча — feminine
    parts.push(plural(th, 'тысяча', 'тысячи', 'тысяч'));
    n %= 1_000;
  }
  if (n > 0) parts.push(...triads(n, fem));
  return parts.filter(Boolean).join(' ');
}

export function amountInWords(amount: number): string {
  const intPart = Math.floor(Math.abs(amount));
  const fractPart = Math.round((Math.abs(amount) - intPart) * 100);
  const intWords = numWords(intPart, false);     // тенге — masculine
  const fractWords = numWords(fractPart, false); // тиын — masculine
  const result = `${intWords} тенге ${fractWords} тиын`;
  return result.charAt(0).toUpperCase() + result.slice(1);
}
