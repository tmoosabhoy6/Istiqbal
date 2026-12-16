import { describe, expect, it } from 'vitest';
import { isFaizHusaini, shortName } from '../src/names';

describe('short names', () => {
  it.each([
    ['Faize Husaini Kuwait', 'FH KUWAIT'],
    ['Fayz E Husayni Trust Mumbai', 'FH MUMBAI'],
    ['Faiz E Husainy Karachi', 'FH KARACHI'],
    ['Fayz e Husayni International Trust UK', 'FH UK'],
    ['Faiz E Husaini UAE Travels LLC', 'FH UAE'],
    ['Faize Husaini Trust Tanzania', 'FH TANZANIA'],
    ['Faiz e Husaini America', 'FH AMERICA'],
    ['Faiz-e-Husaini Pune', 'FH PUNE'],
    ['Rainbow Travels and Tour Inc', 'Rainbow'],
    ['SAIF TOURS', 'Saif'],
    ['Saifee Burhani Tour', 'Saifee Burhani'],
    ['Al Husain Tours And Travels', 'Al Husain'],
    ['Ezzi Tours N Travels', 'Ezzi'],
    ['SHAHI INTERNATIONAL TOURS AND TRAVELS', 'Shahi'],
    ['Huseni Travels', 'Huseni'],
    ['Maimoon Tour And Travels', 'Maimoon'],
    ['Abc Travels Pvt. Ltd.', 'Abc'],
  ])('%s → %s', (input, expected) => {
    expect(shortName(input)).toBe(expected);
  });

  it('does not mistake other Husaini names for Faiz-e-Husaini', () => {
    expect(isFaizHusaini('Qafla-e-Hussaini53')).toBe(false);
    expect(shortName('Qafla-e-Hussaini53')).toBe('Qafla-e-hussaini53');
  });

  it('keeps the name when every word is generic', () => {
    expect(shortName('Tours and Travels')).toBe('Tours And Travels');
  });
});
