// Product search across French, Arabic, Darija and Arabizi.
//
// Rules that keep it safe for stock and prices:
// - an exact SKU always wins;
// - anything containing a digit (capacity, model reference) must match exactly, so 45L is
//   never returned for 105L and "WM-7012" never for "WM-7021";
// - a product of another recognized category is never returned (oven for a freezer).

export type Searchable = { id: string; name: string; sku: string; brand: string | null; model?: string | null; barcode?: string | null }

export type SearchHit<T> = { product: T; score: number; exact: boolean; matchedOn: 'sku' | 'model' | 'barcode' | 'name' | 'partial' }

const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩'

/** Lowercase, no accents, unified Arabic letters, latin digits, single spaces. */
export function normalizeText(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(ARABIC_DIGITS.indexOf(d)))
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .replace(/ؤ/g, 'و')
    .replace(/ئ/g, 'ي')
    .replace(/[ڭگ]/g, 'ك')
    .replace(/ڤ/g, 'ف')
    .replace(/پ/g, 'ب')
    .replace(/ـ/g, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[’'`]/g, ' ')
    .replace(/(\d),(\d)/g, '$1.$2')
    .replace(/["”″]/g, ' inch ')
    .replace(/[^\p{L}\p{N}.]+/gu, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/** Letters and digits only: "WM-70 12/B" and "wm7012b" are the same reference. */
export function normalizeReference(input: string): string {
  return normalizeText(input).replace(/[^\p{L}\p{N}]/gu, '')
}

const UNITS: [string, string][] = [
  ['l', 'litres|litre|liters|liter|litr|ltrs|ltr|lt|l|لترات|لتر|ليترو|ليتر|يترو|ايترو|itro|litro'],
  ['kg', 'kilogrammes|kilogramme|kilos|kilo|kgs|kg|كيلوغرام|كيلوغ|كيلو|كلغ|كغ'],
  ['inch', 'pouces|pouce|inches|inch|بوصه|بوص|بوس'],
  ['w', 'watts|watt|w|واط|وات'],
  ['btu', 'btu'],
  ['cm', 'cm|سم'],
]

const END = '(?![\\p{L}\\p{N}])'
const UNIT_PATTERNS = UNITS.map(
  ([unit, words]) => [unit, new RegExp(`(?<![\\p{L}\\p{N}.])(\\d+(?:\\.\\d+)?)\\s*(?:${words})${END}`, 'gu')] as const
)

// Canonical category -> the ways people write it (after normalizeText).
const CATEGORIES: Record<string, string[]> = {
  dishwasher: ['lave vaisselle', 'dishwasher', 'ماكينه الماعن', 'ماكينه المواعن', 'غساله الصحون', 'غساله صحون', 'غساله اطباق', 'makina dyal lmaa3n', 'makinat lmaa3n'],
  washer: ['machine a laver', 'machines a laver', 'lave linge', 'washing machine', 'ماكينه التصبين', 'ماكينه تصبين', 'ماكينه الصابون', 'ماكينه صابون', 'مكينه التصبين', 'مكينه تصبين', 'الة التصبين', 'اله التصبين', 'اله تصبين', 'اله غسيل', 'غساله ملابس', 'غساله', 'makina tsbin', 'makinat tsbin', 'makina dyal tsbin', 'makina d tsbin', 'machina tsbin', 'makina tasbin', 'makinat tasbin', 'makinat sabon', 'makina sabon'],
  dryer: ['seche linge', 'مجفف ملابس', 'نشافه'],
  freezer: ['congelateur', 'congelateurs', 'congelo', 'freezer', 'فريزر', 'فريزور', 'فريزير', 'كونجيلاتور', 'كونجلاتور', 'كونجيلاطور', 'مجمد', 'friser', 'frizer', 'congilateur', 'konjilator'],
  fridge: ['refrigerateur', 'refrigerateurs', 'frigidaire', 'frigo', 'fridge', 'refrigerator', 'تلاجه', 'ثلاجه', 'فريجيدير', 'فريكو', 'talaja', 'tallaja', 'telaja', 'tlaja', 'thalaja'],
  microwave: ['micro ondes', 'micro onde', 'microondes', 'microonde', 'microwave', 'ميكرو اوند', 'ميكرواوند', 'ميكروويف', 'ميكرو ويف', 'mikro ond'],
  airfryer: ['friteuse sans huile', 'air fryer', 'airfryer', 'friteuse', 'قلايه', 'مقلاه هوائيه', 'اير فراير', 'qellaya', 'fritoza'],
  cooker: ['cuisiniere', 'cuisinieres', 'gaziniere', 'كوزينيره', 'كوزينيير', 'طباخ', 'بوطاجي', 'butagaz four'],
  hob: ['plaque de cuisson', 'plaque a gaz', 'plaque gaz', 'plaque', 'بلاك', 'بلاكه', 'موقد'],
  oven: ['four electrique', 'four encastrable', 'four', 'oven', 'فران', 'فرن', 'فورنو', 'ferran', 'forno'],
  hood: ['hotte aspirante', 'hotte', 'هوط', 'شفاط'],
  tv: ['television', 'televiseur', 'smart tv', 'tele', 'tv', 'تلفازه', 'تلفاز', 'تلفزه', 'تلفزيون', 'تيفي', 'telfaza', 'tlfaza', 'telfaz'],
  airco: ['climatiseur', 'climatiseurs', 'climatisation', 'climatizeur', 'clim', 'split', 'air conditioner', 'كليماتيزور', 'كليماتيزر', 'كليم', 'مكيف', 'klimatizor', 'climatizor'],
  waterheater: ['chauffe eau', 'chauffe bain', 'chauffe eaux', 'شوفو', 'شوف او', 'سخان الماء', 'سخان ماء', 'سخان', 'chofo', 'choffo'],
  heater: ['radiateur', 'chauffage', 'مدفاه', 'دفايه', 'شوفاج', 'رادياتور', 'chofaj'],
  fan: ['ventilateur', 'ventilateurs', 'مروحه', 'فونتيلاتور', 'vontilator', 'فانتيلاتور'],
  vacuum: ['aspirateur', 'aspirateurs', 'اسبيراتور', 'مكنسه كهرباييه', 'مكنسه', 'aspirator'],
  iron: ['fer a repasser', 'centrale vapeur', 'مصلوحه', 'مكواه', 'حديده', 'maslou7a', 'mesluha'],
  kettle: ['bouilloire', 'مقراج', 'غلايه', 'moqraj', 'mo9raj', 'boulwar'],
  coffee: ['machine a cafe', 'cafetiere', 'expresso', 'espresso', 'ماكينه القهوه', 'ماكينه قهوه', 'makinat l9ahwa', 'makina 9ahwa', 'makina dyal l9ahwa'],
  blender: ['blender', 'mixeur', 'mixer', 'خلاط', 'طحانه', 'khallat', 'khlat'],
  kneader: ['petrin', 'robot petrin', 'عجانه', '3ejjana', 'عجان'],
  juicer: ['extracteur de jus', 'presse agrumes', 'centrifugeuse', 'عصاره'],
}

// Brands written in Arabic, and category words that are not enough on their own.
const BRANDS: Record<string, string> = {
  دايكو: 'daiko', ديكو: 'daiko', ايتيمات: 'itimat', اتيمات: 'itimat', سامسونغ: 'samsung', سامسونج: 'samsung',
  سامسونك: 'samsung', ويرلبول: 'whirlpool', بوش: 'bosch', سيمنس: 'siemens', هايير: 'haier', هاير: 'haier',
  هايسنس: 'hisense', هيسنس: 'hisense', شاومي: 'xiaomi', مولينكس: 'moulinex', مولينيكس: 'moulinex', تيفال: 'tefal',
  فيليبس: 'philips', براون: 'braun', سوني: 'sony', باناسونيك: 'panasonic', توشيبا: 'toshiba', شارب: 'sharp',
  بيكو: 'beko', كاندي: 'candy', انديسيت: 'indesit', اريستون: 'ariston', الجي: 'lg', ميديا: 'midea', 'تي سي ال': 'tcl',
}

const STOP_WORDS = new Set(
  `le la les l un une de du des d a au aux en et ou pour avec sur dans mon ma mes ce cette ces quel quelle est sont
   prix combien reste stock produit produits article articles chez moi nous il y
   the of for in my how much many is are price product products
   ديال ديالي ديالو د شحال الثمن ثمن تمن التمن سعر بشحال عندي عندنا بقا بقى باقي في ف فالستوك فيه فيهم الستوك ستوك من على عطيني اعطيني
   بغيت شرينا شريت نشري هاد هادي هادو البرودوي برودوي المنتوج المنتج منتج منتوج واش كاين كاينه و مع شنو اللي لي ليا هو هي تاع
   chhal ch7al chhal taman tamane ttaman bch7al bchhal dyal dial dyali diali d 3andi 3andna andi b9a bqa baqi f fstock fstok stok lli li hadi had
   wach kayn kayna 3tini atini bghit chrina chrit m3a mn ta3 produi lproduit`
    .split(/\s+/)
    .map(normalizeText)
    .filter(Boolean)
)

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const AR_PREFIX = '(?:وال|فال|بال|كال|لل|ال)?'

const PHRASES = [
  ...Object.entries(CATEGORIES).flatMap(([key, words]) => words.map((w) => ({ from: normalizeText(w), to: `#${key}` }))),
  ...Object.entries(BRANDS).map(([ar, brand]) => ({ from: normalizeText(ar), to: brand })),
]
  // Longest first: "lave vaisselle" and "ماكينه قهوه" before shorter ones.
  .sort((a, b) => b.from.length - a.from.length)
  .map(({ from, to }) => {
    const prefix = /^\p{Script=Arabic}/u.test(from) ? AR_PREFIX : ''
    return { to, re: new RegExp(`(?<![\\p{L}\\p{N}#])${prefix}${escape(from)}${END}`, 'gu') }
  })

/** Search tokens: categories as "#washer", capacities as "105l", other words as typed. */
export function tokenize(input: string): string[] {
  let text = ` ${normalizeText(input)} `
  for (const { re, to } of PHRASES) text = text.replace(re, ` ${to} `)
  for (const [unit, re] of UNIT_PATTERNS) text = text.replace(re, (_, n: string) => ` ${Number(n)}${unit} `)
  const tokens = text
    .split(' ')
    .filter(Boolean)
    .filter((t) => !STOP_WORDS.has(t))
    .map((t) => (/^\p{Script=Arabic}+$/u.test(t) && t.length > 4 ? t.replace(/^(?:وال|فال|بال|لل|ال)/, '') : t))
    .filter((t) => !STOP_WORDS.has(t))
  return [...new Set(tokens)]
}

const CAPACITY = /^(\d+(?:\.\d+)?)(l|kg|inch|w|btu|cm)$/
const hasDigit = (t: string) => /\d/.test(t)
// Arabizi words use digits as letters (3, 7, 9): "ta3", "l9ahwa".
const isArabizi = (t: string) => /^[a-z]*[2379][a-z]+$|^[a-z]+[2379][a-z]*$/.test(t) && (t.match(/\d/g) ?? []).length === 1 && t.length > 4

const LETTERS: Record<string, string> = {
  ب: 'b', ت: 't', ث: 't', ج: 'j', ح: 'h', خ: 'h', د: 'd', ذ: 'd', ر: 'r', ز: 'z', س: 's', ش: 'x', ص: 's', ض: 'd',
  ط: 't', ظ: 'd', غ: 'g', ف: 'f', ق: 'k', ك: 'k', ل: 'l', م: 'm', ن: 'n', ه: 'h', ع: '', ا: '', و: '', ي: '', ء: '',
}

/** Consonants only, same alphabet for Arabic and Latin, to compare spoken names. */
export function skeleton(token: string): string {
  const latin = /\p{Script=Arabic}/u.test(token)
    ? [...token].map((c) => LETTERS[c] ?? '').join('')
    : token
        .replace(/ch|sh/g, 'x').replace(/kh/g, 'h').replace(/gh/g, 'g').replace(/ph/g, 'f').replace(/ou/g, '')
        .replace(/3/g, '').replace(/7/g, 'h').replace(/9/g, 'k')
        .replace(/[cq]/g, 'k').replace(/v/g, 'f').replace(/p/g, 'b')
        .replace(/[aeiouyw]/g, '')
  return latin.replace(/(.)\1+/g, '$1')
}

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = row
  }
  return prev[b.length]
}

/** How well one query word matches one product word, from 0 to 1. */
function wordMatch(q: string, p: string): number {
  if (q === p) return 1
  if (q.startsWith('#') || p.startsWith('#')) return 0
  if (hasDigit(p) || (hasDigit(q) && !isArabizi(q))) return 0
  if (q.length >= 3 && p.startsWith(q)) return 0.85
  if (q.length >= 4 && p.length >= 4) {
    const max = Math.min(q.length, p.length) >= 8 ? 2 : 1
    if (Math.min(q.length, p.length) >= 5 && editDistance(q, p, max) <= max) return 0.75
  }
  const sq = skeleton(q)
  const arabic = /\p{Script=Arabic}/u.test(q) !== /\p{Script=Arabic}/u.test(p)
  if (sq === skeleton(p) && (sq.length >= 3 || (arabic && sq.length === 2))) return 0.65
  return 0
}

type Indexed = { tokens: string[]; categories: string[]; capacities: Map<string, string[]>; refs: string[]; sku: string; name: string }

function capacitiesOf(tokens: string[]): Map<string, string[]> {
  const map = new Map<string, string[]>()
  for (const t of tokens) {
    const m = CAPACITY.exec(t)
    if (m) map.set(m[2], [...(map.get(m[2]) ?? []), m[1]])
  }
  return map
}

function index(p: Searchable): Indexed {
  const tokens = [...new Set([...tokenize(p.name), ...tokenize(p.brand ?? ''), ...tokenize(p.sku), ...tokenize(p.model ?? '')])]
  return {
    tokens,
    // Categories from the name only: an SKU like "TV-01" says little, a name says it all.
    categories: tokenize(p.name).filter((t) => t.startsWith('#')),
    capacities: capacitiesOf(tokenize(p.name)),
    refs: [p.sku, p.model ?? '', p.barcode ?? '', ...p.name.split(/\s+/)].map(normalizeReference).filter(Boolean),
    sku: normalizeReference(p.sku),
    name: normalizeText(p.name),
  }
}

/** True when both texts state a capacity in the same unit and no value is shared. */
export function capacitiesConflict(a: string, b: string): boolean {
  const ca = capacitiesOf(tokenize(a))
  const cb = capacitiesOf(tokenize(b))
  for (const [unit, values] of ca) {
    const other = cb.get(unit)
    if (other && !values.some((v) => other.includes(v))) return true
  }
  return false
}

export function searchProducts<T extends Searchable>(products: T[], query: string): SearchHit<T>[] {
  const ref = normalizeReference(query)
  const tokens = tokenize(query)
  if (!ref) return []
  const queryName = normalizeText(query)
  const categories = tokens.filter((t) => t.startsWith('#'))

  const hits: (SearchHit<T> & { complete: boolean })[] = []
  for (const product of products) {
    const p = index(product)
    if (p.sku === ref) {
      hits.push({ product, score: 100, exact: true, matchedOn: 'sku', complete: true })
      continue
    }
    const code = (['model', 'barcode'] as const).find((k) => product[k] && normalizeReference(product[k]) === ref)
    if (code) {
      hits.push({ product, score: 100, exact: true, matchedOn: code, complete: true })
      continue
    }
    if (p.name === queryName) {
      hits.push({ product, score: 99, exact: true, matchedOn: 'name', complete: true })
      continue
    }
    if (tokens.length === 0) continue
    if (categories.length && p.categories.length && !categories.some((c) => p.categories.includes(c))) continue

    let sum = 0
    let weight = 0
    let rejected = false
    let partialRef = false
    let complete = true
    for (const q of tokens) {
      const cap = CAPACITY.exec(q)
      const strict = !isArabizi(q) && hasDigit(q)
      const w = q.startsWith('#') ? 2 : strict ? 2 : 1.5
      weight += w
      let best = 0
      for (const t of p.tokens) best = Math.max(best, wordMatch(q, t))
      if (best === 0 && strict && !cap) {
        const number = /^\d+(?:\.\d+)?$/.test(q)
        // A bare "105" matches the capacity 105L; a reference matches one it begins.
        if (number && p.tokens.some((t) => CAPACITY.exec(t)?.[1] === q)) best = 0.95
        else {
          const r = normalizeReference(q)
          if (p.refs.includes(r)) best = 1
          else if (r.length >= 4 && p.refs.some((x) => x.startsWith(r))) {
            best = 0.7
            partialRef = true
          }
        }
      }
      if (best === 0 && strict) {
        rejected = true
        break
      }
      if (best === 0) complete = false
      sum += best * w
    }
    if (rejected || weight === 0) continue
    const ratio = sum / weight
    if (ratio < 0.5) continue
    // Among equal matches, prefer the name with the fewest extra words.
    const extra = Math.max(0, p.tokens.length - tokens.length)
    hits.push({
      product,
      score: Math.round((ratio * 90 - Math.min(5, extra * 0.5) - (partialRef ? 3 : 0)) * 10) / 10,
      exact: false,
      matchedOn: 'partial',
      complete,
    })
  }
  // When some products match every word, the ones that miss a word are noise.
  const kept = hits.some((h) => h.complete) ? hits.filter((h) => h.complete) : hits
  return kept
    .map(({ product, score, exact, matchedOn }) => ({ product, score, exact, matchedOn }))
    .sort((a, b) => b.score - a.score || a.product.name.localeCompare(b.product.name))
}
