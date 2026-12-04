"""Cooperative cancellation shared by the worker, provider subprocesses and jobs."""


class JobCancelled(Exception):
    pass


def check(cancelled):
    if cancelled is not None and cancelled():
        raise JobCancelled
