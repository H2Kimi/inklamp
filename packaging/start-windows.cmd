@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
set "HERE=%~dp0"
if not exist "%HERE%node.exe" goto missing
"%HERE%node.exe" -e "process.exit(process.versions.node === '@NODE_VERSION@' ? 0 : 1)" >nul 2>&1
if errorlevel 1 goto broken
"%HERE%node.exe" "%HERE%packaging\portable.ts"
if errorlevel 1 goto failed
exit /b 0

:missing
rem 在压缩包里直接双击时，系统只把这一个文件放到临时文件夹里运行：路径里有 .zip\ 或 \AppData\Local\Temp\
set "ZIPPED="
if /i not "%HERE:.zip\=%"=="%HERE%" set "ZIPPED=1"
if /i not "%HERE:\AppData\Local\Temp\=%"=="%HERE%" set "ZIPPED=1"
if defined ZIPPED goto zipped
echo 文件不全，打不开。
echo 请把整个压缩包重新解压一遍：右键压缩包，选「全部解压缩」，再双击解压出来的「启动」。
echo 还不行的话，看看杀毒软件有没有把里面的文件拦下或删掉。
pause
exit /b 1

:zipped
echo 你是在压缩包里直接打开的，这样用不了。
echo 请先关掉这个窗口，右键压缩包，选「全部解压缩」，
echo 再打开解压出来的文件夹，双击里面的「启动」。
pause
exit /b 1

:broken
echo 打不开：这个软件需要 64 位的 Windows 10 或 11。
echo 电脑没问题的话，把整个压缩包重新解压一遍再试；还不行，看看杀毒软件有没有拦下它。
pause
exit /b 1

:failed
echo.
echo 没能打开。上面没写原因的话：把整个压缩包重新解压一遍再试；还不行，看看杀毒软件有没有拦下它。
pause
exit /b 1
