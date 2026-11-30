// Activation gateway for the CRM interface.
document.addEventListener('DOMContentLoaded', () => {
    const gateway = document.getElementById('licenseGateway');
    const form = document.getElementById('licenseActivationForm');
    const codeInput = document.getElementById('gatewayCodeInput');
    const button = document.getElementById('gatewayActivateButton');
    const alertBox = document.getElementById('gatewayAlert');
    const warningBar = document.getElementById('licenseWarningBar');
    const remainingText = document.getElementById('licenseTimeRemaining');
    const spinner = button.querySelector('.gateway-spinner');
    const submitIcon = button.querySelector('.gateway-submit-icon');
    const submitLabel = button.querySelector('.gateway-submit-label');
    let expiryTimer = null;
    let licenseSyncTimer = null;
    let remainingBaseMs = 0;
    let remainingBaseTime = 0;

    function showGatewayMessage(message, type) {
        alertBox.className = `gateway-alert show ${type}`;
        alertBox.textContent = message;
    }

    function setSubmitting(isSubmitting) {
        button.disabled = isSubmitting;
        spinner.style.display = isSubmitting ? 'block' : 'none';
        submitIcon.style.display = isSubmitting ? 'none' : '';
        submitLabel.textContent = isSubmitting ? 'جارٍ التحقق...' : 'تفعيل ومتابعة';
    }

    function hideGateway() {
        gateway.classList.add('gateway-hidden');
        window.setTimeout(() => {
            gateway.hidden = true;
        }, 400);
    }

    function showExpiredGateway() {
        gateway.hidden = false;
        gateway.classList.remove('gateway-hidden');
        showGatewayMessage('انتهت مدة التفعيل. أدخل كود تفعيل جديد للمتابعة.', 'warning');
    }

    function showRequiredGateway() {
        gateway.hidden = false;
        gateway.classList.remove('gateway-hidden');
        showGatewayMessage('البرنامج غير مفعّل. أدخل كود التفعيل للمتابعة.', 'warning');
    }

    function updateRemainingTime(expiresAt) {
        const elapsedMs = remainingBaseTime ? Date.now() - remainingBaseTime : 0;
        const remainingMs = remainingBaseMs
            ? Math.max(0, remainingBaseMs - elapsedMs)
            : (Date.parse(expiresAt) - Date.now());
        if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
            remainingText.textContent = 'انتهت مدة التفعيل. أدخل كوداً جديداً للمتابعة.';
            warningBar.classList.add('show', 'license-warning-expired');
            showExpiredGateway();
            return false;
        }

        const totalSeconds = Math.ceil(remainingMs / 1000);
        const days = Math.floor(totalSeconds / 86400);
        const hours = Math.floor((totalSeconds % 86400) / 3600);
        const minutes = Math.floor((totalSeconds % 3600) / 60);
        const seconds = totalSeconds % 60;
        const parts = [];
        if (days) parts.push(`${days} يوم`);
        if (hours) parts.push(`${hours} ساعة`);
        if (minutes) parts.push(`${minutes} دقيقة`);
        parts.push(`${seconds} ثانية`);

        remainingText.textContent = `متبقي على انتهاء التفعيل: ${parts.join(' و ')}`;
        warningBar.classList.add('show');
        warningBar.classList.toggle('license-warning-expiring', remainingMs <= 3 * 24 * 60 * 60 * 1000);
        warningBar.classList.remove('license-warning-expired');
        return true;
    }

    function handleLicenseStatus(license) {
        if (!license || !license.active || !license.expiresAt) {
            warningBar.classList.remove('show');
            if (expiryTimer) {
                window.clearInterval(expiryTimer);
                expiryTimer = null;
            }
            remainingBaseMs = 0;
            remainingBaseTime = 0;
            if (license && license.status === 'expired') showExpiredGateway();
            else showRequiredGateway();
            return;
        }

        hideGateway();
        if (expiryTimer) window.clearInterval(expiryTimer);
        remainingBaseMs = Number.isFinite(Number(license.msLeft))
            ? Number(license.msLeft)
            : Math.max(0, Date.parse(license.expiresAt) - Date.now());
        remainingBaseTime = Date.now();
        if (updateRemainingTime(license.expiresAt)) {
            expiryTimer = window.setInterval(() => {
                if (!updateRemainingTime(license.expiresAt)) {
                    window.clearInterval(expiryTimer);
                    expiryTimer = null;
                }
            }, 1000);
        }
    }

    async function checkLicenseStatus() {
        try {
            const response = await fetch('/api/license/status', { cache: 'no-store' });
            const result = await response.json();
            if (!response.ok || !result.success) {
                throw new Error(result.error || 'تعذر التحقق من حالة الترخيص.');
            }
            handleLicenseStatus(result.license);
            if (!result.license.active) {
                codeInput.focus();
            }
        } catch (error) {
            showGatewayMessage(error.message || 'تعذر الاتصال بالخادم للتحقق من التفعيل.', 'error');
        }
    }

    if (licenseSyncTimer) window.clearInterval(licenseSyncTimer);
    licenseSyncTimer = window.setInterval(checkLicenseStatus, 60 * 1000);

    if (typeof socket !== 'undefined') {
        socket.on('license_status_changed', handleLicenseStatus);
    }

    form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const code = codeInput.value.trim();
        if (!code) {
            showGatewayMessage('يرجى إدخال كود التفعيل.', 'error');
            codeInput.focus();
            return;
        }

        alertBox.className = 'gateway-alert';
        setSubmitting(true);
        try {
            const response = await fetch('/api/license/activate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ code })
            });
            const result = await response.json();
            if (!response.ok || !result.success || !result.license.active) {
                throw new Error(result.error || 'تعذر تفعيل البرنامج بهذا الكود.');
            }

            handleLicenseStatus(result.license);
            codeInput.classList.remove('input-error');
            codeInput.classList.add('input-success');
            showGatewayMessage('تم التفعيل بنجاح. جارٍ فتح البرنامج...', 'success');
            window.setTimeout(() => window.location.reload(), 900);
        } catch (error) {
            codeInput.classList.remove('input-success');
            codeInput.classList.add('input-error');
            showGatewayMessage(error.message || 'تعذر تفعيل البرنامج. تحقق من الكود وحاول مرة أخرى.', 'error');
            setSubmitting(false);
        }
    });

    codeInput.addEventListener('input', () => {
        codeInput.classList.remove('input-error', 'input-success');
        if (alertBox.classList.contains('error')) {
            alertBox.className = 'gateway-alert';
            alertBox.textContent = '';
        }
    });

    checkLicenseStatus();
});
