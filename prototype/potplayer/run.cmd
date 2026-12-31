@echo off
rem Build with the compiler that ships with Windows, then run. Arguments are passed through.
setlocal
set "OUT=%~dp0..\..\..\build"
if not exist "%OUT%" mkdir "%OUT%"
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /platform:x64 /target:winexe /r:System.Windows.Forms.dll /r:System.Drawing.dll /out:"%OUT%\probe.exe" "%~dp0Probe.cs"
if errorlevel 1 exit /b 1
if "%~1"=="" (start "" "%OUT%\probe.exe") else (start "" /wait "%OUT%\probe.exe" %*)
