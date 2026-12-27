"""Scoring tests for mt5_scanner.py. They use a pretend MetaTrader5, so no terminal is
needed. Run with: python test_mt5_scanner.py
"""
import random
import sys
import unittest
from types import SimpleNamespace as NS

NAMES = ("M5", "M15", "M30", "H1", "H4")
book = {}
mt5 = NS(copy_rates_from_pos=lambda symbol, timeframe, start, count: book[symbol][timeframe],
         **{f"TIMEFRAME_{name}": name for name in NAMES})
sys.modules["MetaTrader5"] = mt5
import mt5_scanner  # noqa: E402  (must come after the pretend package)


def candles(rng, drift, noise=0.0005):
    price, rows = 1.1, []
    for i in range(50):
        start = price
        price *= 1 + drift * noise + rng.gauss(0, noise)
        wick = abs(rng.gauss(0, noise)) / 2
        rows.append((i * 60, start, max(start, price) + wick, min(start, price) - wick, price, 100))
    return rows


def mirrored(rows):
    return [(t, 2.2 - o, 2.2 - l, 2.2 - h, 2.2 - c, v) for t, o, h, l, c, v in rows]


def timeframe(gap=0.0, macd=0.0, momentum=0.0, rsi=50):
    return {"indicators": {"rsi": rsi, "macd_histogram": macd, "current_price": 1.0, "volatility": 0},
            "trend": {"trend": "NEUTRAL", "gap": gap, "band": 0.001, "momentum": momentum}}


class ScoringTests(unittest.TestCase):
    def pairs(self, drift, count):
        rng = random.Random(3)
        for _ in range(count):
            book["UP"] = {name: candles(rng, drift) for name in NAMES}
            book["DOWN"] = {name: mirrored(rows) for name, rows in book["UP"].items()}
            yield mt5_scanner.scan_symbol("UP"), mt5_scanner.scan_symbol("DOWN")

    def test_a_fall_scores_like_its_mirror_image_rise(self):
        for drift in (0, 0.1, 0.25, 0.5):
            for up, down in self.pairs(drift, 40):
                self.assertAlmostEqual(up["score"], down["score"], delta=1)

    def test_strong_falls_are_labelled_sell_and_never_buy(self):
        labels = [down["bias"] for _, down in self.pairs(0.5, 60)]
        self.assertGreater(labels.count("SELL"), 45)
        self.assertNotIn("BUY", labels)

    def test_extreme_rsi_counts_the_same_from_both_sides(self):
        for rsi in (10, 25, 75, 90):
            up, _, _ = mt5_scanner.score_timeframes([timeframe(0.003, 0.002, 5, rsi)])
            down, _, _ = mt5_scanner.score_timeframes([timeframe(-0.003, -0.002, -5, 100 - rsi)])
            self.assertAlmostEqual(up, down)

    def test_timeframes_that_disagree_lower_the_score(self):
        agree, _, _ = mt5_scanner.score_timeframes([timeframe(-0.003)] * 3)
        mixed, _, _ = mt5_scanner.score_timeframes([timeframe(-0.003), timeframe(-0.003), timeframe(0.003)])
        self.assertGreater(agree, mixed)

    def test_a_flat_market_is_neutral(self):
        self.assertEqual(mt5_scanner.score_timeframes([timeframe()] * 5)[:2], (50, "NEUTRAL"))
        self.assertEqual(mt5_scanner.score_timeframes([]), (50, "NEUTRAL", []))


if __name__ == "__main__":
    unittest.main()
