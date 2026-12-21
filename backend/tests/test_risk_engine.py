import unittest
from datetime import datetime, timezone
from risk_engine import evaluate_candidate


def broker(balance="269.17", min_volume="0.01"):
    now = datetime.now(timezone.utc).isoformat()
    return {
        "tradeAllowed": True,
        "account": {"balance": balance, "credit": "80", "freeMargin": "300", "tradeAllowed": True},
        "specification": {"tickSize": "0.01", "minVolume": min_volume, "maxVolume": "100", "volumeStep": "0.01"},
        "quote": {"bid": "2000.00", "ask": "2000.02", "lossTickValue": "0.01", "time": now, "fresh": True},
    }


class RiskEngineTests(unittest.TestCase):
    def candidate(self, **kwargs):
        value = {"symbol": "XAUUSD", "side": "BUY", "stop_loss": "1999.00", "take_profit": "2002.00"}
        value.update(kwargs)
        return value

    def test_cash_balance_excludes_credit_and_passes_safe_minimum(self):
        result = evaluate_candidate(self.candidate(), broker(), daily_drawdown_pct=0, total_drawdown_pct=0, consecutive_losses=0)
        self.assertTrue(result.allowed)
        self.assertEqual(result.risk_cash, "0.0269")
        self.assertEqual(result.execution_enabled, False)\n        self.assertEqual(result.lots, "0.02")\n\n    def test_growth_allocation_is_separate_and_caps_risk_base(self):\n        result = evaluate_candidate(self.candidate(), broker(balance="1000"), daily_drawdown_pct=0, total_drawdown_pct=0, consecutive_losses=0, growth_allocation_cash="2.69")\n        self.assertEqual(result.risk_cash, "0.0269")\n\n    def test_flip_mode_requires_two_to_one_reward_risk(self):\n        result = evaluate_candidate(self.candidate(take_profit="2001.00"), broker(), daily_drawdown_pct=0, total_drawdown_pct=0, consecutive_losses=0)\n        self.assertFalse(result.allowed)\n        self.assertTrue(any("reward-to-risk" in reason for reason in result.reasons))

    def test_minimum_volume_over_one_percent_is_blocked(self):
        result = evaluate_candidate(self.candidate(), broker(min_volume="10.00"), daily_drawdown_pct=0, total_drawdown_pct=0, consecutive_losses=0)
        self.assertFalse(result.allowed)
        self.assertIn("Minimum broker volume would exceed the 1% cash-balance risk budget. Skip this setup.", result.reasons)

    def test_three_losses_blocks(self):
        result = evaluate_candidate(self.candidate(), broker(), daily_drawdown_pct=0, total_drawdown_pct=0, consecutive_losses=3)
        self.assertFalse(result.allowed)

    def test_daily_and_total_drawdown_block(self):
        result = evaluate_candidate(self.candidate(), broker(), daily_drawdown_pct=5, total_drawdown_pct=10, consecutive_losses=0)
        self.assertFalse(result.allowed)
        self.assertGreaterEqual(len(result.reasons), 2)

    def test_wrong_side_stop_blocks(self):
        result = evaluate_candidate(self.candidate(stop_loss="2001.00"), broker(), daily_drawdown_pct=0, total_drawdown_pct=0, consecutive_losses=0)
        self.assertFalse(result.allowed)


if __name__ == "__main__":
    unittest.main()
