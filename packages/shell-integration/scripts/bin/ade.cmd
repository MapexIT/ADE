@echo off
rem SM-23: see the file "ade" beside this one.
if /i "%~1"=="continue" goto continue
echo ade continue   Continue the agents conversation of this terminal on ADEs Sessions page.
echo                Run it after the CLI has ended, or from inside it (in Claude Code: ! ade continue).
if "%~1"=="" exit /b 0
if /i "%~1"=="help" exit /b 0
if /i "%~1"=="--help" exit /b 0
if /i "%~1"=="-h" exit /b 0
exit /b 1
:continue
if "%ADE_TERMINAL%"=="" goto outside
if not exist "%ADE_INBOX%\" goto outside
setlocal
set "ask=%ADE_INBOX%\%ADE_TERMINAL%.%RANDOM%%RANDOM%"
>"%ask%.tmp" echo continue
move /y "%ask%.tmp" "%ask%.ask" >nul || exit /b 1
echo ADE continues this conversation on the Sessions page.
exit /b 0
:outside
echo ade: this works in a terminal inside ADE. 1>&2
exit /b 1
