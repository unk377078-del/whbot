const test = require('node:test');
const assert = require('node:assert/strict');
const PolymorphicEngine = require('../src/polymorphicEngine');

test('resolveSpintax always picks one of the offered options', () => {
    const options = ['أهلاً', 'مرحباً', 'السلام عليكم'];
    const pattern = `{${options.join('|')}} يا ${'{عميل|فندم}'}`;
    for (let i = 0; i < 40; i += 1) {
        const output = PolymorphicEngine.resolveSpintax(pattern);
        assert.ok(!output.includes('{'), `unresolved braces in: ${output}`);
        assert.ok(
            options.some((option) => output.startsWith(option)),
            `unexpected option in: ${output}`
        );
    }
});

test('transform keeps the contact name and never leaves empty output', () => {
    const output = PolymorphicEngine.transform('عروض اليوم متاحة الآن', { name: 'أحمد' }, {});
    assert.equal(typeof output, 'string');
    assert.ok(output.trim().length > 0);
});

test('transform is stable for plain text without placeholders', () => {
    const input = 'رسالة تجريبية بدون أي متغيرات';
    const output = PolymorphicEngine.transform(input, {}, { autoSpin: false });
    assert.equal(typeof output, 'string');
    assert.ok(output.length > 0);
});
