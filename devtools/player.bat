@echo off
setlocal
rem Run from the output directory. ACL is the MIT-licensed header-only v1.3.5.
if not defined ACL_DIR set "ACL_DIR=%~dp0..\..\..\acl-src\acl-1.3.5"
if not exist "%ACL_DIR%\includes\acl" (
    echo Set ACL_DIR to a checkout of nfrechette/acl v1.3.5.
    exit /b 1
)
where cl.exe >nul 2>nul && goto build
for /f "usebackq tokens=*" %%a in (`"%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "VS=%%a"
if not defined VS exit /b 1
call "%VS%\VC\Auxiliary\Build\vcvarsall.bat" x64 >nul || exit /b 1
:build
cl /nologo /O2 /MT /EHsc /std:c++17 /I "%ACL_DIR%\includes" "%~dp0player.cpp" /Fe:player.exe || exit /b 1
copy /y "%ACL_DIR%\LICENSE" acl-license.txt >nul
