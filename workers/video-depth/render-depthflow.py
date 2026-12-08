#!/opt/depthflow/bin/python
"""Use a bounded software-EGL sampling budget for hosted DepthFlow jobs."""

import math
import sys

from depthflow.__main__ import main


args = sys.argv[1:]
if "main" in args and "--ssaa" in args:
    width = int(args[args.index("-w") + 1])
    height = int(args[args.index("-h") + 1])
    sampling = min(0.7, math.sqrt(1_000_000 / (width * height)))
    seconds = float(args[args.index("--time") + 1])
    sampling *= min(1.0, math.sqrt(4.0 / seconds))
    args[args.index("--ssaa") + 1] = str(sampling)
    args[args.index("--quality") + 1] = "15"
sys.argv[1:] = args
sys.exit(main())
