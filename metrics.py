"""Bounded, process-local aggregates. Updated only on the ASGI event loop."""
from collections import Counter, defaultdict, deque
from math import ceil
from time import perf_counter


class Metrics:
    def __init__(self):
        self.started = perf_counter()
        self.counts = Counter()
        self.samples = defaultdict(lambda: deque(maxlen=512))

    def elapsed(self, name, start):
        self.samples[name].append((perf_counter() - start) * 1000)

    def snapshot(self):
        timings = {}
        for name, samples in self.samples.items():
            values = sorted(samples)
            timings[name] = {'samples': len(values), **{
                f'p{p}': round(values[ceil(len(values) * p / 100) - 1], 2) for p in (50, 95, 99)}}
        return {'uptime_seconds': int(perf_counter() - self.started), 'counts': dict(self.counts),
                'latency_ms': timings}
