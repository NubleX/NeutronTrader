import { describe, expect, it } from 'bun:test';
import { pumpCanonicalPool } from './pumpswap.ts';

describe('pumpCanonicalPool', () => {
  it('derives the PumpSwap pool a pump.fun graduation migrates into', () => {
    expect(pumpCanonicalPool('VFJudeZzRdptxmytqBTVMdmqEgJwTj5fTk9U8kDpump')).toBe('2qrojsGeNg99JcoeZ5afyzogMwzenVjH6ejvZFbz7xNw');
    expect(pumpCanonicalPool('9Xai3yYqP3bzDB7M6rReQS58A6emWCWyUrDeLhWapump')).toBe('GkijuFLqH56bNrQ5sRNY9stCHzjMj7Yo1gT83Zxfuu4B');
    expect(pumpCanonicalPool('25FXdBJ1ewRUjPvWen5HoaZ8WBS1sBFhVa5h65k8pump')).toBe('94s4RpZMYeQoZwv1guBGkMz72eMrxWhWV9TEKrfhMk57');
  });
});
