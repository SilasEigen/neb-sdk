"""From a light curve to the 784 input values of the models: a global and a local view of the folded dip.

Floating point enters in this module and nowhere else. Two machines can round a view differently, so a receipt names the hash of
the 784 integer values, not the light curve.
"""
import math

from .model import N_GLOBAL, N_LOCAL


def _median(v):
    s = sorted(v)
    n = len(s)
    return s[n // 2] if n % 2 else (s[n // 2 - 1] + s[n // 2]) / 2


def _binned(phase, flux, lo, hi, n):
    bins = [[] for _ in range(n)]
    for x, y in zip(phase, flux):
        k = math.floor((x - lo) / (hi - lo) * n)
        if 0 <= k < n:
            bins[k].append(y)
    out = [_median(v) if v else None for v in bins]
    have = [v for v in out if v is not None]
    fill = _median(have) if have else 0.0
    return [fill if v is None else v for v in out]


def _levels(v):
    m0 = _median(v)
    v = [x - m0 for x in v]
    m = -min(v)
    return [0] * len(v) if m <= 0 else [min(7, max(0, round(-7 * x / m))) for x in v]


def views(time, flux, period, t0, duration_hours):
    """`time` and `period` in days, `t0` the middle of a dip, `flux` relative and already detrended.

    Returns 784 values in 0..7: the depth below the median over the whole period (583 bins), then over two dip
    durations on each side of the dip (201 bins).
    """
    if len(time) != len(flux) or not time:
        raise ValueError("time and flux have the same length, above zero")
    if period <= 0 or duration_hours <= 0:
        raise ValueError("the period and the duration are above zero")
    phase = [(x - t0 + period / 2) % period - period / 2 for x in time]
    w = min(2 * duration_hours / 24.0, period / 2)
    return _levels(_binned(phase, flux, -period / 2, period / 2, N_GLOBAL)) + _levels(_binned(phase, flux, -w, w, N_LOCAL))
