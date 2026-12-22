---
name: wg-performance
description: Measure WebGrenade popup initialization, content observers, background work, CPU use, and memory when investigating performance or validating a performance change.
---

Record package SHA, browser version, profile state, fixture size, and measurement settings. Compare repeatable cold and warm popup runs from navigation to a usable panel. Use multiple samples and report the number of runs, median, and variation with representative traces where appropriate.

For content performance, repeat enable, disable, and navigation on a synthetic page with bounded mutations. Check observer count and teardown, outstanding timers, and CPU or heap trends after cleanup. Inspect extension background wakeups and idle transitions independently in each browser. Avoid conclusions from DevTools traces that hold the worker awake unless that change in measurement conditions is recorded.
