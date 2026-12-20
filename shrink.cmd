@echo off
setlocal
uv run --script "%~dp0scripts\shrink_figs.py" %*
