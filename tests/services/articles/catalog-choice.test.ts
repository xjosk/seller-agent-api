import { describe, expect, it } from 'vitest';
import { reservationNumbers } from '../../../src/services/articles/catalog/catalog-choice.js';

describe('reservationNumbers', () => {
  it.each(['Reservar', 'Quiero reservar', 'Apartar', 'Quiero apartar'])(
    'accepts the same article selections with «%s»',
    (command) => {
      expect(reservationNumbers(command)).toEqual([]);
      expect(reservationNumbers(`${command} 1, 2`)).toEqual([1, 2]);
      expect(reservationNumbers(`${command} el segundo y uno`)).toEqual([2, 1]);
    },
  );
});
