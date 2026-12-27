"""Order tests for mt5_connector.py. They use a pretend MetaTrader5, so nothing reaches
a terminal or a broker. Run with: python test_mt5_connector.py
"""
import contextlib
import io
import json
import sys
import unittest
from types import SimpleNamespace as NS

DEMO, CONTEST, REAL = 0, 1, 2

# Same values as the real package.
mt5 = NS(
    TRADE_ACTION_DEAL=1, TRADE_RETCODE_DONE=10009, ORDER_TIME_GTC=0,
    ORDER_TYPE_BUY=0, ORDER_TYPE_SELL=1, POSITION_TYPE_BUY=0,
    ORDER_FILLING_FOK=0, ORDER_FILLING_IOC=1, ORDER_FILLING_RETURN=2,
    ACCOUNT_TRADE_MODE_DEMO=DEMO,
    symbol_info_tick=lambda symbol: NS(bid=1.1, ask=1.1002),
    positions_get=lambda ticket: [NS(ticket=ticket, symbol="EURUSDm", type=0, volume=0.1)],
)
sys.modules["MetaTrader5"] = mt5
import mt5_connector  # noqa: E402  (must come after the pretend package)


class OrderTests(unittest.TestCase):
    def setUp(self):
        self.sent = []
        self.set_symbol(filling_mode=3)
        self.set_account(DEMO)
        mt5.order_send = self.order_send

    def order_send(self, request):
        self.sent.append(request)
        return NS(retcode=mt5.TRADE_RETCODE_DONE, comment="done", order=1, deal=1, price=1.1, volume=0.1)

    def set_symbol(self, filling_mode):
        mt5.symbol_info = lambda symbol: NS(visible=True, filling_mode=filling_mode)

    def set_account(self, trade_mode):
        mt5.account_info = lambda: NS(login=1, server="Test", trade_mode=trade_mode)

    def test_filling_is_one_the_symbol_accepts(self):
        # filling_mode flags: 1 = FOK allowed, 2 = IOC allowed
        for flags, expected in [(3, mt5.ORDER_FILLING_IOC), (2, mt5.ORDER_FILLING_IOC), (1, mt5.ORDER_FILLING_FOK),
                                (0, mt5.ORDER_FILLING_RETURN), (None, mt5.ORDER_FILLING_RETURN)]:
            with self.subTest(flags=flags):
                self.sent.clear()
                self.set_symbol(filling_mode=flags)
                self.assertTrue(mt5_connector.execute_trade("EURUSDm", "BUY", 0.1)["success"])
                self.assertTrue(mt5_connector.close_position(7)["success"])
                self.assertEqual([r["type_filling"] for r in self.sent], [expected, expected])

    def test_demo_only_order_is_sent_only_on_a_demo_account(self):
        for trade_mode, expected in [(DEMO, 1), (CONTEST, 0), (REAL, 0)]:
            with self.subTest(trade_mode=trade_mode):
                self.sent.clear()
                self.set_account(trade_mode)
                result = mt5_connector.execute_trade("EURUSDm", "BUY", 0.1, demo_only=True)
                self.assertEqual(result["success"], bool(expected))
                self.assertEqual(len(self.sent), expected)

    def test_demo_only_order_is_not_sent_when_the_account_is_unreadable(self):
        mt5.account_info = lambda: None
        self.assertFalse(mt5_connector.execute_trade("EURUSDm", "BUY", 0.1, demo_only=True)["success"])
        self.assertEqual(self.sent, [])

    def test_command_line_as_the_server_calls_it(self):
        self.set_account(REAL)
        mt5_connector.ensure_mt5_running = lambda: True  # the real one starts the terminal
        order = ["mt5_connector.py", "trade", "EURUSDm", "SELL", "0.1", "1.2", "1.3", "AI Generated"]
        for argv, expected in [(order, True), (order + ["demo-only"], False)]:
            with self.subTest(argv=argv[-1]):
                out = io.StringIO()
                sys.argv = argv
                with contextlib.redirect_stdout(out), contextlib.redirect_stderr(io.StringIO()):
                    mt5_connector.main()
                self.assertEqual(json.loads(out.getvalue())["success"], expected)
        self.assertEqual(len(self.sent), 1)


if __name__ == "__main__":
    unittest.main()
