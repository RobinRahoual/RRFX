@echo off
setlocal
title Installation de RR FX

rem Installe le panneau RR FX pour Premiere Pro : copie le dossier RRFX dans les
rem extensions Adobe et autorise les extensions non signees.
rem Pas de parentheses dans les messages : elles cassent les blocs des fichiers .bat.

set "SRC=%~dp0RRFX"
set "DEST=%APPDATA%\Adobe\CEP\extensions\RRFX"
set "LOG=%TEMP%\installation-rrfx.log"

if exist "%SRC%\CSXS\manifest.xml" goto have_src

rem Le dossier RRFX n'est pas a cote du script : lance depuis le zip, ou script copie seul.
rem On telecharge alors le dernier pack publie sur GitHub, comme le fait le script Mac.
echo Le dossier RRFX n'est pas a cote de ce script.
echo Telechargement de la derniere version de RR FX...
echo.
set "PACK=%TEMP%\rrfx-pack"
set "PS=[Net.ServicePointManager]::SecurityProtocol=[Net.SecurityProtocolType]::Tls12; $ErrorActionPreference='Stop'; $r=Invoke-RestMethod 'https://api.github.com/repos/RobinRahoual/RRFX/releases/latest' -Headers @{'User-Agent'='RRFX'}; $a=$r.assets | Where-Object { $_.name -like '*installation.zip' } | Select-Object -First 1; $z=Join-Path $env:TEMP 'rrfx-pack.zip'; Invoke-WebRequest $a.browser_download_url -OutFile $z -UseBasicParsing; if (Test-Path $env:TEMP\rrfx-pack) { Remove-Item $env:TEMP\rrfx-pack -Recurse -Force }; Expand-Archive $z $env:TEMP\rrfx-pack -Force"
powershell -NoProfile -ExecutionPolicy Bypass -Command "%PS%" > "%LOG%" 2>&1
for /d %%d in ("%PACK%\*") do if exist "%%d\RRFX\CSXS\manifest.xml" set "SRC=%%d\RRFX"
if not exist "%SRC%\CSXS\manifest.xml" goto no_src

:have_src
echo Installation de RR FX dans :
echo   "%DEST%"
echo.

for %%v in (9 10 11 12 13) do reg add "HKCU\Software\Adobe\CSXS.%%v" /v PlayerDebugMode /t REG_SZ /d 1 /f > nul 2>&1

if exist "%DEST%" rmdir /s /q "%DEST%"
rem Ancien nom du plugin : le panneau CutFX est retire pour ne pas l'avoir en double.
if exist "%APPDATA%\Adobe\CEP\extensions\CutFX" rmdir /s /q "%APPDATA%\Adobe\CEP\extensions\CutFX"
robocopy "%SRC%" "%DEST%" /E /NFL /NDL /NJH /NJS /NP > "%LOG%" 2>&1
if %ERRORLEVEL% GEQ 8 goto failed
if not exist "%DEST%\CSXS\manifest.xml" goto failed

echo Termine. RR FX est installe dans le dossier des extensions Adobe :
echo   "%DEST%"
echo.
echo Le dossier telecharge, celui de ce script, ne sert plus : tu peux le supprimer.
echo Redemarre Premiere Pro, puis : Fenetre ^> Extensions ^> RR FX
goto end

:failed
echo La copie a echoue. Detail enregistre dans :
echo   %LOG%
echo Ferme Premiere Pro puis relance ce script.
echo Si ca persiste, fais une capture de cette fenetre et envoie-la a @robin.rahoual.
goto end

:no_src
echo Le dossier RRFX est introuvable et le telechargement a echoue.
echo Soit tu as une connexion internet et tu relances ce script.
echo Soit tu decompresses tout le pack zip dans un dossier : clic droit sur
echo le zip, Extraire tout, puis lance le script depuis le dossier extrait.
echo Detail enregistre dans :
echo   %LOG%
goto end

:end
echo.
pause
