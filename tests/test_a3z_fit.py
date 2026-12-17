"""Reusable A3Z model artifacts and predictions on new shot tables."""
import os
import tempfile
import unittest
from pathlib import Path

import numpy as np
import pandas as pd

# xg.paths reads these settings at import time; keep this test isolated from local databases.
os.environ["XG_DATA_DIR"] = tempfile.mkdtemp(prefix="xg-test-")
os.environ["DATABASE_URL"] = ""

from xg.a3z.fit_weights import load_model, predict, save_model, train


class FittedModelTest(unittest.TestCase):
    def test_saved_model_can_predict_new_shots_with_or_without_constant(self):
        rng = np.random.default_rng(2024)
        xg = rng.uniform(0.03, 0.25, size=400)
        screened = rng.integers(0, 2, size=len(xg))
        p = 1 / (1 + np.exp(-(np.log(xg / (1 - xg)) + 0.7 * screened)))
        training = pd.DataFrame({
            "goal": rng.binomial(1, p),
            "xg_moneypuck": xg,
            "screen_opponent": screened,
        })
        new_shots = pd.DataFrame({
            "xg_moneypuck": [0.05, 0.2],
            "screen_opponent": [0, 1],
        })

        with tempfile.TemporaryDirectory() as temp_dir:
            model_path = Path(temp_dir) / "model.json"
            for features, constant in ((("screen_opponent",), True),
                                       (("screen_opponent",), False), ((), True)):
                with self.subTest(features=features, constant=constant):
                    fit = train(training, features=features, constant=constant)
                    expected = predict(fit, new_shots)
                    save_model(fit, model_path)
                    actual = predict(model_path, new_shots)
                    np.testing.assert_allclose(actual["xg_adjusted"], expected["xg_adjusted"])

    def test_loader_rejects_an_unsupported_model_format(self):
        with tempfile.TemporaryDirectory() as temp_dir:
            model_path = Path(temp_dir) / "model.json"
            model_path.write_text('{"format_version": 2}', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "Unsupported or invalid"):
                load_model(model_path)


if __name__ == "__main__":
    unittest.main()
