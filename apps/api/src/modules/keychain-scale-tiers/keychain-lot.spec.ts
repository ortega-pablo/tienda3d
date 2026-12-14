import { keychainLotTotal, splitKeychainLot } from './keychain-lot';

describe('Llaveros personalizados: tandas y sueltos (F24·1)', () => {
  it('arma tandas completas y deja el resto suelto', () => {
    expect(splitKeychainLot(4, 5)).toEqual({ batches: 0, loose: 4 });
    expect(splitKeychainLot(5, 5)).toEqual({ batches: 1, loose: 0 });
    expect(splitKeychainLot(37, 5)).toEqual({ batches: 7, loose: 2 });
    expect(splitKeychainLot(50, 5)).toEqual({ batches: 10, loose: 0 });
  });

  it('cobra las tandas al precio de tanda y los sueltos al individual', () => {
    expect(keychainLotTotal({ batches: 7, loose: 2 }, 6750, 1950)).toBe(51150);
    expect(keychainLotTotal({ batches: 0, loose: 4 }, 6750, 1950)).toBe(7800);
    expect(keychainLotTotal({ batches: 10, loose: 0 }, 6550, 1950)).toBe(65500);
  });

  it('una tanda inválida cuenta de a uno', () => {
    expect(splitKeychainLot(3, 0)).toEqual({ batches: 3, loose: 0 });
  });
});
