// NeutronTrader engine - OHLCV bar shared by the indicators.
export interface OhlcvBar {
  ts: number;       // unix ms, start of bar
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  trades: number;
}
