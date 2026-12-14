import React, { useState } from "react";
import { useBinance } from "../context/BinanceContext";
import { SUPPORTED_SYMBOLS_MAP, SUPPORTED_SYMBOLS, AssetBalance } from "../types";
import { Trash2, AlertCircle, TrendingUp, TrendingDown, Eye, EyeOff } from "lucide-react";

export const UserPositions: React.FC = () => {
  const { portfolio, tickers, cancelOrder, resetPortfolio } = useBinance();
  const [activeTab, setActiveTab] = useState<"orders" | "assets" | "history">("orders");
  const [hideZero, setHideZero] = useState<boolean>(true);

  // Format Helper
  const formatTime = (timestamp: number) => {
    return new Date(timestamp).toLocaleString();
  };

  // Calculate live value of a specific asset holding
  const getAssetValuation = (asset: string, totalAmount: number): number => {
    if (asset === "USDT") return totalAmount;
    
    // Find first symbol paired with this asset
    const activePair = SUPPORTED_SYMBOLS.find(
      (sym) => SUPPORTED_SYMBOLS_MAP[sym]?.base === asset
    );

    if (!activePair) return 0;
    const price = tickers[activePair]?.price || 0;
    return totalAmount * price;
  };

  // Calculate overall portfolio total value
  const totalPortfolioValue = React.useMemo(() => {
    let sum = 0;
    Object.values(portfolio.balances).forEach((bal: any) => {
      const b = bal as AssetBalance;
      const total = b.free + b.locked;
      sum += getAssetValuation(b.asset, total);
    });
    return sum;
  }, [portfolio.balances, tickers]);

  const uniqueOpenOrders = React.useMemo(() => {
    const seen = new Set<string>();
    return portfolio.openOrders.filter((ord) => {
      if (!ord || !ord.id || seen.has(ord.id)) return false;
      seen.add(ord.id);
      return true;
    });
  }, [portfolio.openOrders]);

  const uniqueTradeHistory = React.useMemo(() => {
    const seen = new Set<string>();
    return portfolio.tradeHistory.filter((tr) => {
      if (!tr || !tr.id || seen.has(tr.id)) return false;
      seen.add(tr.id);
      return true;
    });
  }, [portfolio.tradeHistory]);

  return (
    <div id="user-positions-component" className="relative bg-black text-xs h-full flex flex-col select-none overflow-hidden">
      {/* Ambient executive glow accents */}
      <div className="pointer-events-none absolute -top-24 -right-24 w-64 h-64 rounded-full bg-blue-600/10 blur-[80px]" />
      <div className="pointer-events-none absolute top-1/2 -left-20 w-48 h-48 rounded-full bg-[#d4af37]/5 blur-[70px]" />

      {/* Tab Selectors & Controls */}
      <div id="positions-header-tabs" className="relative flex flex-wrap items-center justify-between border-b border-[#1f2937] bg-black">
        <div className="flex overflow-x-auto scrollbar-none">
          <button
            id="tab-open-orders"
            onClick={() => setActiveTab("orders")}
            className={`px-4 py-3 font-semibold border-b-2 text-[11px] whitespace-nowrap transition ${
              activeTab === "orders"
                ? "border-[#d4af37] text-[#d4af37] bg-black shadow-[0_8px_16px_-10px_rgba(212,175,55,0.5)]"
                : "border-transparent text-gray-500 hover:text-blue-300"
            }`}
          >
            Open Orders ({portfolio.openOrders.length})
          </button>
          <button
            id="tab-assets"
            onClick={() => setActiveTab("assets")}
            className={`px-4 py-3 font-semibold border-b-2 text-[11px] whitespace-nowrap transition ${
              activeTab === "assets"
                ? "border-[#d4af37] text-[#d4af37] bg-black shadow-[0_8px_16px_-10px_rgba(212,175,55,0.5)]"
                : "border-transparent text-gray-500 hover:text-blue-300"
            }`}
          >
            Assets / Balances
          </button>
          <button
            id="tab-history"
            onClick={() => setActiveTab("history")}
            className={`px-4 py-3 font-semibold border-b-2 text-[11px] whitespace-nowrap transition ${
              activeTab === "history"
                ? "border-[#d4af37] text-[#d4af37] bg-black shadow-[0_8px_16px_-10px_rgba(212,175,55,0.5)]"
                : "border-transparent text-gray-500 hover:text-blue-300"
            }`}
          >
            Trade History ({portfolio.tradeHistory.length})
          </button>
        </div>

        {/* Global Controls */}
        <div className="flex items-center space-x-3 px-4 py-2 text-[10px] text-gray-500">
          {activeTab === "assets" && (
            <button
              id="toggle-zero-balances"
              onClick={() => setHideZero((prev) => !prev)}
              className="flex items-center hover:text-blue-300 transition cursor-pointer"
            >
              {hideZero ? <EyeOff className="w-3.5 h-3.5 mr-1" /> : <Eye className="w-3.5 h-3.5 mr-1" />}
              <span>{hideZero ? "Show Zero" : "Hide Zero"}</span>
            </button>
          )}

          <button
            id="reset-trading-portfolio"
            onClick={() => {
              if (window.confirm("Are you sure you want to reset your paper trading balance back to 10,000 USDT?")) {
                resetPortfolio();
              }
            }}
            className="text-red-400 hover:text-red-300 hover:underline transition uppercase font-bold text-[9px]"
          >
            Reset Balance
          </button>
        </div>
      </div>

      {/* Tab Panels Contents */}
      <div id="positions-content-scroller" className="relative flex-1 overflow-y-auto custom-scrollbar min-h-[140px]">
        {/* 1. OPEN ORDERS PANEL */}
        {activeTab === "orders" && (
          <div id="open-orders-tab" className="min-w-full">
            {portfolio.openOrders.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-gray-500">
                <AlertCircle className="w-6 h-6 text-gray-700 mb-2" />
                <span>No active open orders. Try placing a Limit order above!</span>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono">
                  <thead>
                    <tr className="text-[10px] text-gray-500 border-b border-[#1f2937] bg-black/60 select-none">
                      <th className="px-4 py-2 font-normal">Date</th>
                      <th className="px-4 py-2 font-normal">Symbol</th>
                      <th className="px-4 py-2 font-normal">Type</th>
                      <th className="px-4 py-2 font-normal">Side</th>
                      <th className="px-4 py-2 font-normal text-right">Price (USDT)</th>
                      <th className="px-4 py-2 font-normal text-right">Amount</th>
                      <th className="px-4 py-2 font-normal text-right">Est. Total</th>
                      <th className="px-4 py-2 font-normal text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {uniqueOpenOrders.map((ord) => {
                      const symInfo = SUPPORTED_SYMBOLS_MAP[ord.symbol];
                      const sideColor = ord.side === "BUY" ? "text-[#0ecb81]" : "text-[#f6465d]";
                      const total = ord.price * ord.amount;

                      return (
                        <tr
                          id={`open-order-row-${ord.id}`}
                          key={ord.id}
                          className="border-b border-[#1f2937]/60 hover:bg-blue-500/5 transition-colors text-[11px]"
                        >
                          <td className="px-4 py-2.5 text-gray-500 text-[10px]">{formatTime(ord.timestamp)}</td>
                          <td className="px-4 py-2.5 font-bold text-white">
                            {symInfo?.base}
                            <span className="text-gray-500 text-[9px]">/USDT</span>
                          </td>
                          <td className="px-4 py-2.5 text-gray-200">{ord.type}</td>
                          <td className={`px-4 py-2.5 font-bold ${sideColor}`}>{ord.side}</td>
                          <td className="px-4 py-2.5 text-right font-semibold text-gray-200">
                            {ord.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                          </td>
                          <td className="px-4 py-2.5 text-right text-gray-200">
                            {ord.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}
                          </td>
                          <td className="px-4 py-2.5 text-right text-[#e3c16f] font-semibold">
                            {total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT
                          </td>
                          <td className="px-4 py-2.5 text-center">
                            <button
                              id={`cancel-order-btn-${ord.id}`}
                              onClick={() => cancelOrder(ord.id)}
                              title="Cancel Order"
                              className="p-1 hover:bg-red-500/10 text-red-400 hover:text-red-500 rounded transition cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5 mx-auto" />
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* 2. BALANCES & PORTFOLIO ASSETS PANEL */}
        {activeTab === "assets" && (
          <div id="assets-tab" className="px-4 py-3">
            {/* Total balance aggregate overview */}
            <div id="portfolio-valuation-overview" className="relative overflow-hidden flex flex-col sm:flex-row sm:items-center sm:justify-between bg-linear-to-br from-[#0a0c10] to-black p-4 rounded-lg border border-[#d4af37]/25 mb-4 space-y-2 sm:space-y-0">
              <div className="pointer-events-none absolute -top-10 -right-10 w-32 h-32 rounded-full bg-blue-500/10 blur-[50px]" />
              <div className="relative">
                <span className="text-gray-500 text-[10px] uppercase tracking-wider font-bold">Estimated Portfolio Valuation</span>
                <div className="flex items-baseline space-x-2 mt-1">
                  <span className="text-2xl font-bold font-mono bg-linear-to-r from-[#f4d794] via-[#d4af37] to-[#f4d794] bg-clip-text text-transparent">
                    {totalPortfolioValue.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                  <span className="text-xs text-blue-400 font-bold tracking-wide">USDT</span>
                </div>
              </div>
              <div className="relative text-[10px] text-gray-500 leading-relaxed">
                <p>Starting balance: <b className="text-white">10,000 USDT</b></p>
                <p className="mt-0.5">Valuation updates automatically with incoming ticker WebSocket packets.</p>
              </div>
            </div>

            {/* Asset Table Grid */}
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono">
                <thead>
                  <tr className="text-[10px] text-gray-500 border-b border-[#1f2937] select-none">
                    <th className="px-3 py-1.5 font-normal">Asset</th>
                    <th className="px-3 py-1.5 font-normal text-right">Available Balance</th>
                    <th className="px-3 py-1.5 font-normal text-right">In Orders (Locked)</th>
                    <th className="px-3 py-1.5 font-normal text-right">Total Quantity</th>
                    <th className="px-3 py-1.5 font-normal text-right">Value (USDT)</th>
                  </tr>
                </thead>
                <tbody>
                  {/* Generate assets: Always show USDT, then list other symbols in portfolio holding */}
                  {(() => {
                    const assetList = ["USDT"];
                    SUPPORTED_SYMBOLS.forEach((sym) => {
                      const base = SUPPORTED_SYMBOLS_MAP[sym]?.base;
                      if (base && !assetList.includes(base)) assetList.push(base);
                    });

                    return assetList
                      .map((asset) => {
                        const bal = portfolio.balances[asset] || { asset, free: 0, locked: 0 };
                        const total = bal.free + bal.locked;
                        const valuation = getAssetValuation(asset, total);
                        return { asset, free: bal.free, locked: bal.locked, total, valuation };
                      })
                      .filter((item) => {
                        if (!hideZero) return true;
                        // Always show USDT, or assets with balance > 0
                        return item.asset === "USDT" || item.total > 0.000001;
                      })
                      .map((item) => (
                        <tr
                          id={`asset-row-${item.asset}`}
                          key={item.asset}
                          className="border-b border-[#1f2937]/60 hover:bg-blue-500/5 transition-colors text-[11px]"
                        >
                          <td className="px-3 py-2 font-bold text-white flex items-center space-x-1.5">
                            <span className="bg-black border border-[#d4af37]/30 text-[#d4af37] px-1.5 py-0.5 rounded text-[10px]">
                              {item.asset}
                            </span>
                          </td>
                          <td className="px-3 py-2 text-right text-gray-200">
                            {item.free.toLocaleString(undefined, {
                              minimumFractionDigits: item.asset === "USDT" ? 2 : 4,
                              maximumFractionDigits: item.asset === "USDT" ? 2 : 8,
                            })}
                          </td>
                          <td className="px-3 py-2 text-right text-blue-400/80">
                            {item.locked > 0 ? (
                              item.locked.toLocaleString(undefined, {
                                minimumFractionDigits: item.asset === "USDT" ? 2 : 4,
                                maximumFractionDigits: item.asset === "USDT" ? 2 : 8,
                              })
                            ) : (
                              <span className="text-gray-700">-</span>
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-medium text-gray-200">
                            {item.total.toLocaleString(undefined, {
                              minimumFractionDigits: item.asset === "USDT" ? 2 : 4,
                              maximumFractionDigits: item.asset === "USDT" ? 2 : 8,
                            })}
                          </td>
                          <td className="px-3 py-2 text-right font-bold text-[#d4af37]">
                            {item.valuation.toLocaleString(undefined, {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })} USDT
                          </td>
                        </tr>
                      ));
                  })()}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* 3. TRADE HISTORY PANEL */}
        {activeTab === "history" && (
          <div id="trade-history-tab" className="min-w-full">
            {portfolio.tradeHistory.length === 0 ? (
              <div className="flex flex-col items-center justify-center py-10 text-gray-500">
                <AlertCircle className="w-6 h-6 text-gray-700 mb-2" />
                <span>No trades executed yet. Complete a trade above to see logs!</span>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left font-mono">
                  <thead>
                    <tr className="text-[10px] text-gray-500 border-b border-[#1f2937] bg-black/60 select-none">
                      <th className="px-4 py-2 font-normal">Execution Time</th>
                      <th className="px-4 py-2 font-normal">Symbol</th>
                      <th className="px-4 py-2 font-normal">Type</th>
                      <th className="px-4 py-2 font-normal">Side</th>
                      <th className="px-4 py-2 font-normal text-right">Fill Price</th>
                      <th className="px-4 py-2 font-normal text-right">Quantity</th>
                      <th className="px-4 py-2 font-normal text-right">Total Transacted</th>
                    </tr>
                  </thead>
                  <tbody>
                    {uniqueTradeHistory.map((tr) => {
                      const symInfo = SUPPORTED_SYMBOLS_MAP[tr.symbol];
                      const sideColor = tr.side === "BUY" ? "text-[#0ecb81]" : "text-[#f6465d]";
                      const total = tr.price * tr.amount;

                      return (
                        <tr
                          id={`trade-history-row-${tr.id}`}
                          key={tr.id}
                          className="border-b border-[#1f2937]/60 hover:bg-blue-500/5 transition-colors text-[11px]"
                        >
                          <td className="px-4 py-2.5 text-gray-500 text-[10px]">{formatTime(tr.timestamp)}</td>
                          <td className="px-4 py-2.5 font-bold text-white">
                            {symInfo?.base}
                            <span className="text-gray-500 text-[9px]">/USDT</span>
                          </td>
                          <td className="px-4 py-2.5 text-gray-500 uppercase font-bold text-[10px]">{tr.type}</td>
                          <td className={`px-4 py-2.5 font-bold ${sideColor}`}>
                            <span className="flex items-center space-x-1">
                              {tr.side === "BUY" ? <TrendingUp className="w-3.5 h-3.5 mr-1" /> : <TrendingDown className="w-3.5 h-3.5 mr-1" />}
                              {tr.side}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-gray-200">
                            {tr.price.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 4 })}
                          </td>
                          <td className="px-4 py-2.5 text-right text-gray-200">
                            {tr.amount.toLocaleString(undefined, { maximumFractionDigits: 6 })}
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold text-[#e3c16f]">
                            {total.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} USDT
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
