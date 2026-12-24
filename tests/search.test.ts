import { describe, expect, it } from 'vitest'
import { capacitiesConflict, normalizeText, searchProducts, tokenize } from '@/lib/mcp/search'

const names: [string, string, string | null][] = [
  ['Daiko Congélateur 105L', 'DK-CF105', 'Daiko'],
  ['Daiko Congélateur 205L', 'DK-CF205', 'Daiko'],
  ['Daiko Réfrigérateur 105 Litres', 'DK-RF105', 'Daiko'],
  ['Itimat Four électrique 45L', 'IT-F45', 'Itimat'],
  ['Itimat Four électrique 60L', 'IT-F60', 'Itimat'],
  ['Machine à laver Samsung 7kg WW70T', 'WW70T4020', 'Samsung'],
  ['Machine à laver LG 8 KG', 'F4V8', 'LG'],
  ['Lave-vaisselle Bosch 12 couverts', 'SMS25', 'Bosch'],
  ['Smart TV Hisense 43"', 'HS43A6', 'Hisense'],
  ['Machine à café Moulinex', 'MX-CF1', 'Moulinex'],
  ['فريزر إيتيمات 300 لتر', 'IT-300', null],
]
const products = names.map(([name, sku, brand], i) => ({ id: String(i), name, sku, brand }))
const find = (q: string) => searchProducts(products, q).map((h) => h.product.sku)

describe('product search', () => {
  it('finds an exact reference first, whatever the punctuation', () => {
    expect(find('DK-CF105')[0]).toBe('DK-CF105')
    expect(searchProducts(products, 'dk cf105')[0]).toMatchObject({ exact: true, matchedOn: 'sku' })
  })

  it('never returns a neighbouring reference or capacity', () => {
    expect(find('DK-CF106')).toEqual([])
    expect(find('congelateur daiko 105L')).toEqual(['DK-CF105'])
    expect(find('four 45 L')).toEqual(['IT-F45'])
    expect(find('four 50L')).toEqual([])
    expect(capacitiesConflict('Four 45L', 'Four 60 litres')).toBe(true)
    expect(capacitiesConflict('Four 45L', 'Four 45 لتر')).toBe(false)
  })

  it('understands Darija and Arabic questions', () => {
    expect(find('شحال الثمن ديال دايكو 105 لتر؟').sort()).toEqual(['DK-CF105', 'DK-RF105'])
    expect(find('شحال بقا عندي فالستوك ديال Itimat 45L؟')).toEqual(['IT-F45'])
    expect(find('شحال عندي من ماكينة التصبين 7 كيلو؟')).toEqual(['WW70T4020'])
    expect(find('ثلاجة دايكو')).toEqual(['DK-RF105'])
    expect(find('فريزر ٣٠٠ لتر')).toEqual(['IT-300'])
    expect(find('تلفازة 43 بوصة')).toEqual(['HS43A6'])
  })

  it('understands French and Arabizi', () => {
    expect(find('lave linge samsung')).toEqual(['WW70T4020'])
    expect(find('ch7al taman dyal makina tsbin 8 kilo')).toEqual(['F4V8'])
    expect(find('refrigerateur')).toEqual(['DK-RF105'])
    expect(find('machine a cafe')).toEqual(['MX-CF1'])
    expect(find('lave vaisselle')).toEqual(['SMS25'])
  })

  it('tolerates typos in words but not in numbers', () => {
    expect(find('samsoung')).toContain('WW70T4020')
    expect(find('daico congelateur 105')).toEqual(['DK-CF105'])
    expect(find('congelateur 150')).toEqual([])
  })

  it('normalizes text and units', () => {
    expect(normalizeText('Réfrigérateur  À-gaz')).toBe('refrigerateur a gaz')
    expect(tokenize('7,5 كيلو')).toEqual(['7.5kg'])
    expect(tokenize('105 litres')).toEqual(['105l'])
  })

  it('returns nothing for an empty or meaningless query', () => {
    expect(find('')).toEqual([])
    expect(find('شحال الثمن')).toEqual([])
  })
})
