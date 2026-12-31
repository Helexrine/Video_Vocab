@echo off
rem Builds with the compiler that ships with Windows, then starts the sidebar.
rem Program and user data live next to the repository folder, in "build" and "data".
setlocal
set "SRC=%~dp0src"
set "LIB=%~dp0lib"
for %%I in ("%~dp0..") do set "ROOT=%%~fI"
for %%I in ("%~dp0..\..") do set "HOME_DIR=%%~fI"
set "OUT=%HOME_DIR%\build"
if not exist "%OUT%" mkdir "%OUT%"
copy /y "%LIB%\*.dll" "%OUT%" >nul 2>nul
"%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /codepage:65001 /platform:x64 /target:winexe /optimize /win32manifest:"%SRC%\app.manifest" /r:System.Web.Extensions.dll /r:"%LIB%\Microsoft.Web.WebView2.Core.dll" /r:"%LIB%\Microsoft.Web.WebView2.WinForms.dll" /out:"%OUT%\VideoVocab.new.exe" "%SRC%\*.cs"
if errorlevel 1 (pause & exit /b 1)
move /y "%OUT%\VideoVocab.new.exe" "%OUT%\VideoVocab.exe" >nul 2>nul
if exist "%OUT%\VideoVocab.new.exe" del "%OUT%\VideoVocab.new.exe"
if "%~1"=="--build" exit /b 0
start "" "%OUT%\VideoVocab.exe" "%ROOT%" "%HOME_DIR%\data"
