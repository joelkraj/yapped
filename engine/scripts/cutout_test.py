"""Tests for cutout.py's own rules (run by test/cutout.test.ts): python cutout_test.py"""
import os, sys, unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np
from cutout import Steady, black_key, fade_top, firm, judge

H, W = 90, 160


def person(top=10, bottom=H, left=50, right=110, value=255):
    m = np.zeros((H, W), np.float32)
    m[top:bottom, left:right] = value
    return m


def ghost():
    """b5596f at 2.5 s: the model unsure of the whole frame, the creator see-through."""
    m = person(value=120)
    m[0:H, 20:140] = np.maximum(m[0:H, 20:140], 90)
    return m


class SteadyTest(unittest.TestCase):
    def test_a_grey_frame_is_covered_with_the_last_good_one(self):
        s = Steady()
        good = person()
        for _ in range(10):
            s.take(good)
        out = s.take(ghost())
        self.assertTrue(np.array_equal(out, good))
        self.assertEqual(s.covered, 1)

    def test_a_frame_that_keeps_a_sliver_is_covered(self):
        s = Steady()
        good = person()
        for _ in range(10):
            s.take(good)
        sliver = person(top=70, left=90, right=100)
        self.assertTrue(np.array_equal(s.take(sliver), good))
        self.assertTrue(np.array_equal(s.take(np.zeros((H, W), np.float32)), good))
        self.assertEqual(s.covered, 2)

    def test_a_real_move_is_taken_once_the_hold_runs_out(self):
        s = Steady(hold=5)
        for _ in range(10):
            s.take(person())
        moved = person(top=60, left=90, right=100)
        outs = [s.take(moved) for _ in range(8)]
        self.assertTrue(np.array_equal(outs[-1], moved))
        self.assertEqual(s.longest, 5)

    def test_good_frames_pass_through(self):
        s = Steady()
        a, b = person(), person(top=14, left=46, right=112)
        self.assertTrue(np.array_equal(s.take(a), a))
        self.assertTrue(np.array_equal(s.take(b), b))
        self.assertEqual(s.covered, 0)

    def test_the_first_frame_is_taken_even_if_unsure(self):
        s = Steady()
        g = ghost()
        self.assertTrue(np.array_equal(s.take(g), g))


class RulesTest(unittest.TestCase):
    def test_judge(self):
        share, unsure = judge(person())
        self.assertAlmostEqual(share, 60 * 80 / (H * W), places=3)
        self.assertEqual(unsure, 0)
        self.assertGreater(judge(ghost())[1], 0.45)

    def test_firm_drops_faint_grey_and_keeps_the_sure(self):
        m = np.array([[0, 40, 51, 128, 210, 255]], np.float32)
        out = firm(m)
        self.assertEqual(out[0, 0], 0)
        self.assertEqual(out[0, 1], 0)  # a faint smudge on the wall goes
        self.assertEqual(out[0, 5], 255)
        self.assertEqual(out[0, 4], 255)  # mostly sure is whole, not see-through
        self.assertTrue(0 < out[0, 3] < 255)

    def test_fade_top_softens_only_a_head_run_off_the_top(self):
        m = person(top=0)
        out = fade_top(m)
        self.assertEqual(out[0, 80], 0)
        self.assertLess(out[1, 80], 255)
        self.assertEqual(out[10, 80], 255)
        sitting = person(top=10)
        self.assertTrue(np.array_equal(fade_top(sitting), sitting))

    def test_black_key_leaves_no_rim_of_black_room(self):
        frame = np.zeros((H, W, 3), np.uint8)
        frame[20:H, 50:110] = 120
        mask = black_key(frame)
        # (The edge is pulled in: the column just inside the person is not kept, the middle is.)
        self.assertEqual(mask[60, 50], 0)
        self.assertEqual(mask[60, 80], 255)
        self.assertEqual(mask[60, 40], 0)


if __name__ == '__main__':
    unittest.main()
