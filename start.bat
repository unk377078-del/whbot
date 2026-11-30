@echo off
chcp 65001 > nul
title WHBot - نظام إدارة وحملات الواتساب وتصنيف العملاء
echo ===================================================
echo     WHBot - نظام إدارة وحملات الواتساب وتصنيف العملاء
echo ===================================================
echo.
echo جاري بدء تشغيل السيرفر المحلي...
REM The browser is opened by a watcher that waits until port 3000 answers,
REM so the first tab never lands on "site can't be reached".
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "$ok=$false; for($i=0;$i -lt 60;$i++){ try { $c=New-Object Net.Sockets.TcpClient; $c.Connect('127.0.0.1',3000); $c.Close(); $ok=$true; break } catch { Start-Sleep -Milliseconds 500 } }; if($ok){ Start-Process 'http://127.0.0.1:3000' }"
node src/server.js
echo.
echo تم إيقاف السيرفر.
pause
