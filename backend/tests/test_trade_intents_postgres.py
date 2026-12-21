import os
import threading
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import psycopg


DATABASE_URL = os.environ.get("DATABASE_URL")


@unittest.skipUnless(DATABASE_URL, "DATABASE_URL is required for PostgreSQL integration tests")
class TradeIntentPostgresTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        root = Path(__file__).resolve().parents[1]
        with psycopg.connect(DATABASE_URL) as conn:
            with conn.cursor() as cur:
                for migration in sorted((root / "migrations").glob("*.sql")):
                    cur.execute(migration.read_text())
            conn.commit()

    def setUp(self):
        # Each test gets an isolated logical account state. The production
        # unresolved-intent guard is intentionally global for this one-account
        # deployment, so clear prior test fixtures to terminal states.
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                """UPDATE public.trade_intents
                   SET status='PROTECTED', reconciled_at=NOW(), updated_at=NOW()
                   WHERE status IN ('SUBMITTING','UNKNOWN','VERIFYING_FILL','UNPROTECTED_CRITICAL')"""
            )
            conn.commit()
        self.key = "ci-" + os.urandom(12).hex()

    def reserve(self, key):
        with psycopg.connect(DATABASE_URL) as conn:
            row = conn.execute(
                "SELECT result, intent_id, current_status FROM public.reserve_trade_intent(%s,%s,%s,%s,%s)",
                (key, "ci-signal", "XAUUSD", "BUY", '{"test":true}'),
            ).fetchone()
            conn.commit()
            return row

    def test_concurrent_same_key_has_one_reservation_and_one_audit(self):
        # Independent PostgreSQL connections exercise the unique-index race.
        barrier = threading.Barrier(2)

        def call():
            barrier.wait(timeout=10)
            return self.reserve(self.key)

        with ThreadPoolExecutor(max_workers=2) as pool:
            results = list(pool.map(lambda _: call(), range(2)))

        self.assertEqual(sorted(row[0] for row in results), ["DUPLICATE", "RESERVED"])
        self.assertEqual(results[0][1], results[1][1])
        with psycopg.connect(DATABASE_URL) as conn:
            row = conn.execute(
                "SELECT duplicate_count, status FROM public.trade_intents WHERE idempotency_key=%s",
                (self.key,),
            ).fetchone()
            audit = conn.execute(
                "SELECT count(*) FROM public.trade_intent_duplicates WHERE idempotency_key=%s",
                (self.key,),
            ).fetchone()[0]
        self.assertEqual(row[0], 1)
        self.assertEqual(audit, 1)

    def test_unknown_state_blocks_account_until_reconciled(self):
        reserved = self.reserve(self.key)
        intent_id = reserved[1]
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute("UPDATE public.trade_intents SET status='UNKNOWN' WHERE id=%s", (intent_id,))
            conn.commit()
            self.assertTrue(conn.execute("SELECT public.has_unresolved_trade_intents()").fetchone()[0])
            conn.execute(
                "UPDATE public.trade_intents SET status='PROTECTED', reconciled_at=NOW() WHERE id=%s",
                (intent_id,),
            )
            conn.commit()
            self.assertFalse(conn.execute("SELECT public.has_unresolved_trade_intents()").fetchone()[0])

    def test_unresolved_unknown_blocks_new_reservation(self):
        original = self.reserve(self.key)
        with psycopg.connect(DATABASE_URL) as conn:
            conn.execute(
                "UPDATE public.trade_intents SET status='UNKNOWN' WHERE id=%s",
                (original[1],),
            )
            conn.commit()
        blocked = self.reserve(self.key + "-new")
        self.assertEqual(blocked[0], "BLOCKED_UNRESOLVED")
        self.assertIsNone(blocked[1])


if __name__ == "__main__":
    unittest.main()
