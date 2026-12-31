@echo off
cd /d "%~dp0"
echo FFVII Rebirth Mesh Patcher
echo.
echo Close the game. Use patch.py for 1.005 or unpatch.py for 1.004.
echo.
echo Installed mods on 1.005
echo   python patch.py --list           Check installed mods
echo   python patch.py --all            Fix mods and keep backups
echo   python patch.py --restore --all  Restore the originals
echo   python patch.py --help           More options
echo.
echo For a download, drag its folder or ZIP onto patch.py or unpatch.py.
echo.
echo Set up the Windows app once
echo   python -m pip install -r requirements-app.txt
echo Open the app
echo   python app.py
echo.
cmd /k
