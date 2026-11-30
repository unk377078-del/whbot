#!/usr/bin/env node
const licensing = require('./licensing');

function parseArgs(argv) {
    const pos = [];
    const flags = {};
    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg.startsWith('--')) {
            const key = arg.slice(2);
            const next = argv[i + 1];
            if (!next || next.startsWith('--')) {
                flags[key] = true;
            } else {
                flags[key] = next;
                i++;
            }
        } else {
            pos.push(arg);
        }
    }
    return { pos, flags };
}

function printHelp() {
    console.log(`WHBot License & Packages Admin CLI

Usage:
  node src/licenseAdmin.js status
  node src/licenseAdmin.js admin-pin set <PIN>
  node src/licenseAdmin.js packages list
  node src/licenseAdmin.js packages add --name "<Name>" --numbers <N> [--devices 1] [--days 30] [--price 0] [--currency EGP]
  node src/licenseAdmin.js packages update <id> [--name "<Name>"] [--numbers <N>] [--devices <N>] [--days <N>] [--price <N>] [--currency EGP]
  node src/licenseAdmin.js packages delete <id>
  node src/licenseAdmin.js codes list
  node src/licenseAdmin.js codes generate (--package <id> | --numbers <N> [--name "<Label>"]) [--devices 1] [--days 30] [--count 1] [--note "<Note>"] [--portable]
  node src/licenseAdmin.js codes revoke <CODE|ID>
  node src/licenseAdmin.js remote codes list
  node src/licenseAdmin.js remote codes generate --numbers <N> [--name "<Label>"] [--devices 1] [--days 30] [--count 1] [--note "<Note>"]
  node src/licenseAdmin.js remote codes import <CODE> --numbers <N> [--name "<Label>"] [--devices 1] [--days 30]
  node src/licenseAdmin.js remote codes revoke <CODE>
  node src/licenseAdmin.js remote devices list --code <CODE>
  node src/licenseAdmin.js remote devices revoke --code <CODE> --device <MACHINE_ID>
`);
}

const { pos, flags } = parseArgs(process.argv.slice(2));
const [cmd, sub, arg3] = pos;

async function main() {
  try {
    if (!cmd || cmd === 'help' || flags.help) {
        printHelp();
        process.exit(0);
    }

    if (cmd === 'remote') {
        if (!licensing.remoteLicense.isConfigured()) {
            throw new Error('Set LICENSE_API_URL before using remote license administration.');
        }
        if (sub === 'codes' && arg3 === 'list') {
            const result = await licensing.remoteLicense.adminRequest('admin.codes');
            console.table(result.codes);
            process.exit(0);
        }
        if (sub === 'codes' && arg3 === 'generate') {
            const result = await licensing.remoteLicense.adminRequest('admin.generate', {
                packageName: flags.name || 'باقة مخصصة',
                maxNumbers: Number(flags.numbers),
                maxDevices: Number(flags.devices || 1),
                durationDays: Number(flags.days || 30),
                count: Number(flags.count || 1),
                notes: flags.note || ''
            });
            console.log('Generated remote activation code(s):');
            result.codes.forEach((code) => {
                console.log(`  ${code.code} (${code.packageName} | ${code.maxNumbers} numbers | ${code.durationDays} days | ${code.maxDevices} device(s))`);
            });
            process.exit(0);
        }
        if (sub === 'codes' && arg3 === 'import') {
            const result = await licensing.remoteLicense.adminRequest('admin.importCode', {
                code: pos[3],
                packageName: flags.name || 'باقة مستوردة',
                maxNumbers: Number(flags.numbers),
                maxDevices: Number(flags.devices || 1),
                durationDays: Number(flags.days || 30)
            });
            console.log(`Imported remote code ending in ${result.codeSuffix}. The customer must activate it again while online.`);
            process.exit(0);
        }
        if (sub === 'codes' && arg3 === 'revoke') {
            const result = await licensing.remoteLicense.adminRequest('admin.revokeCode', { code: pos[3] });
            console.log(result.success ? 'Remote code revoked.' : 'Remote code was not revoked.');
            process.exit(0);
        }
        if (sub === 'devices' && arg3 === 'list') {
            const result = await licensing.remoteLicense.adminRequest('admin.devices', { code: flags.code });
            console.table(result.devices);
            process.exit(0);
        }
        if (sub === 'devices' && arg3 === 'revoke') {
            const result = await licensing.remoteLicense.adminRequest('admin.revokeDevice', {
                code: flags.code,
                machineId: flags.device
            });
            console.log(result.success ? 'Remote device revoked.' : 'Remote device was not revoked.');
            process.exit(0);
        }
    }

    if (cmd === 'status') {
        console.log(JSON.stringify(licensing.getLicenseStatus(), null, 2));
        process.exit(0);
    }

    if (cmd === 'admin-pin' && sub === 'set') {
        if (!arg3) throw new Error('PIN required: node src/licenseAdmin.js admin-pin set <PIN>');
        licensing.setAdminPinForce(arg3);
        console.log('Owner admin PIN updated successfully.');
        process.exit(0);
    }

    if (cmd === 'packages') {
        if (sub === 'list') {
            console.table(licensing.listPackages(false));
            process.exit(0);
        }
        if (sub === 'add') {
            const pkg = licensing.createPackage({
                name: flags.name,
                description: flags.desc || flags.description || '',
                max_numbers: Number(flags.numbers),
                max_devices: Number(flags.devices || 1),
                duration_days: Number(flags.days || 30),
                price: Number(flags.price || 0),
                currency: flags.currency || 'EGP'
            });
            console.log('Package created:', pkg);
            process.exit(0);
        }
        if (sub === 'update') {
            if (!arg3) throw new Error('Package ID required.');
            const updates = {};
            if (flags.name !== undefined) updates.name = flags.name;
            if (flags.numbers !== undefined) updates.max_numbers = Number(flags.numbers);
            if (flags.devices !== undefined) updates.max_devices = Number(flags.devices);
            if (flags.days !== undefined) updates.duration_days = Number(flags.days);
            if (flags.price !== undefined) updates.price = Number(flags.price);
            if (flags.currency !== undefined) updates.currency = flags.currency;
            if (flags.active !== undefined) updates.is_active = flags.active === '1' || flags.active === 'true';
            const pkg = licensing.updatePackage(Number(arg3), updates);
            console.log('Package updated:', pkg);
            process.exit(0);
        }
        if (sub === 'delete') {
            licensing.deletePackage(Number(arg3));
            console.log('Package deleted.');
            process.exit(0);
        }
    }

    if (cmd === 'codes') {
        if (sub === 'list') {
            console.table(licensing.listActivationCodes(100));
            process.exit(0);
        }
        if (sub === 'generate') {
            const created = licensing.generateCodesForPackage({
                packageId: flags.package ? Number(flags.package) : null,
                packageName: flags.name || 'باقة مخصصة',
                maxNumbers: flags.numbers ? Number(flags.numbers) : undefined,
                maxDevices: flags.devices ? Number(flags.devices) : 1,
                durationDays: flags.days ? Number(flags.days) : 30,
                count: flags.count ? Number(flags.count) : 1,
                notes: flags.note || '',
                portable: Boolean(flags.portable)
            });
            console.log('Generated activation code(s):');
            created.forEach(c => console.log(`  ${c.code}  (${c.package_name} | ${c.max_numbers} numbers | ${c.duration_days} days)`));
            process.exit(0);
        }
        if (sub === 'revoke') {
            licensing.revokeActivationCode(arg3);
            console.log('Code revoked.');
            process.exit(0);
        }
    }

    printHelp();
    process.exit(1);
  } catch (err) {
      console.error('Error:', err.message);
      process.exit(1);
  }
}

main();
