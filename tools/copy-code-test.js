import {findCode, hasCode, notificationText, phoneCopyCode, RecentCodes} from '../lib/copyCode.js';

const fillToCut = end => 'x'.repeat(4096 - 'Your code\n'.length - end.length) + end;
const appText = '<#> 4046  is your One Time Password (OTP) for Lenskart. OTP is valid for 15 mins. kYp4fg8LQfy';
const cases = [
    [appText, '4046', 'VM-EXMPLE'],
    ['<#> Use 482913 to log in to Example. AB1/CD23EFG', '482913'],
    ['[#] Your Example code is: 4046 kYp4fg8LQfy', '4046'],
    ['&lt;#&gt; OTP 4046\nAB12CD34+EF ', '4046'],
    ['OTP AB12CD34/EF', 'AB12CD34'],
    ['<#> OTP AB12CD34/EF', null],
    ['[#] Confirm #482913', null],
    ['OTP for txn of INR 5000 at EXAMPLE is 482913. Do not share it with anyone.', '482913'],
    ['OTP for payment of Rs. 5000 on card XX1234 is 482913.', '482913'],
    ['Dear Customer, OTP to login to A/c XX1234 is 482913. Valid for 10 mins.', '482913'],
    ['Rs 5000 debited. Login to confirm', null],
    ['Your code to confirm a $1,250.00 purchase on card ending in 1234 is 482913', '482913', '72000'],
    ['<#> 482913 is your Example code. kYp4fg8LQfy', '482913', '72000'],
    ['Your Example code is 482913', '482913', '720001'],
    ['Your OTP for the card ending in 1234 is 482913', '482913'],
    ['Verify the card ending in ** 1234', null],
    ['Login from a new device. Call 1-800-555-0123', null, '72000'],
    ['Verify your Example account in the app', null, '720001'],
    ['Verify XX1234', null],
    ['Your code is XXX123456', null],
    ['Your code is XX1234A', 'XX1234A'],
    ['482913 is your verification code', '482913'],
    ['Your Google verification code is G-482913', '482913'],
    ['Use 4829 as Microsoft account security code', '4829'],
    ["Your Apple Account code is: 482913. Don't share it. @apple.com #482913", '482913'],
    ['Your login code: 482 913', '482913'],
    ['Your code is 7KQ2M9', '7KQ2M9'],
    ['Your code: 7KQ2M9', '7KQ2M9'],
    ['Your login code is a7Bq92', 'a7Bq92'],
    ['x9k2m4 is your verification code', 'x9k2m4'],
    ['Your login code is "a7Bq92"', 'a7Bq92'],
    ['Your code is “a7Bq92”.', 'a7Bq92'],
    ["'a7Bq92' is the login code", 'a7Bq92'],
    ['Your code is “a7Bq92".', null],
    ['Your code is "482913"', '482913'],
    ['Return Code: ab12345678 123 items available', 'ab12345678'],
    ['Return Code: AB12345678 123 items available', 'AB12345678'],
    ['123 12345678ab is your return code', '12345678ab'],
    [[
        'Drop off your return in-store by Tue, Dec 29',
        'Return Initiated: [Example Jeans]',
        '‌ ‌ ‌ ‌ ',
        'Order number: 2000000-12345678',
        'Show the return barcode on your phone.',
        'Return Code: 4821kqzm',
        '1 item to return',
        'Paypal',
        '$19.99',
    ].join('\n'), '4821kqzm', 'Walmart.com'],
    ['123-456 is your one-time password', '123456', 'Amazon'],
    ['Your PIN is 0420', '0420'],
    ['Your order #48291375 has shipped', null],
    ['Your code is ready, meeting at 12:30', null],
    ['Verify your account: call +1 555 123 4567', null],
    ['Verify your account: call +1 (555) 123-4567', null],
    ['Verify your account: call +1(555)123-4567', null],
    ['555 123 4567 is your verification code', '5551234567'],
    ['Payment of $4,829.00 confirmed', null],
    ['Flight UA 4829 confirmed', null],
    ['Card ending in 4829 was used to log in', null],
    ['Sensitive notification content hidden', null],
    ['Use promo code SAVE20NOW', null],
    ['Use code a1b2c3 at checkout', null],
    ['Promo code: save20now', null],
    ['Promo code: "SAVE20NOW". Confirm at checkout.', null],
    ['‘SAVE20NOW’ is your promo code. Confirm at checkout.', null],
    ['save20now is your promo code. Confirm at checkout.', null],
    ['Promo code: save20now is your discount code. Confirm at checkout.', null],
    ['save20now is your promo code. Your sign-in code is 482913.', '482913'],
    ['SAVE20NOW is your promo code. Your sign-in code is 482913.', '482913'],
    ['Promo code: SAVE20NOW. Your sign-in code is 482913.', '482913'],
    ['Promo code: save20now is your discount code.', '482913', 'Your sign-in code is 482913'],
    ['Your code is ready, file report2026v1 attached', null],
    ['Verify with mp3player42', null],
    ['Code review at 2026-11-28', null],
    ['Your codes 482913 and 551204', null],
    ['Meet at 4829 Main St to confirm', null],
    ['Meet at 4829 mainst to confirm', null],
    ['Meet at 4829 Main st. to confirm', null],
    ['mail.google.com\nAndromeda test code\nYour Example verification code is 482913.', '482913'],
    ['<b>482913</b> is your code', '482913'],
    ['Your code&#58; 482913', '482913'],
    ['mail2.example.com\nYour code is ready', null],
    ['482913.example.com\nYour code is ready', null],
    ['localhost:4829\nYour code is ready', null],
    ['code.example.com\n482913', null],
    ['Code hidden by your phone. Open it on your phone.', null],
    ['WA-482913 is the verification code', '482913'],
    ['Your security code is FB-000042', '000042'],
    ['Your authentication code is ４８２\u200b９１３', '482913'],
    ['Your code is <a href="https://example.com/?q=1>0">4&#x38;2913</a>', '482913'],
    ['123-4567-890 is your two-factor code', '1234567890'],
    ['Confirm 1234-5678-9012', null],
    ['Confirm 123 456 789 012', null],
    ['Your code 012345678', null],
    ['The barcode is 482913', null],
    ['The zipcode and postcode are 482913', null],
    ['Use discount code 482913', null],
    ['Use coupon code 482913', null],
    ['Use gift card code 482913', null],
    ['Use referral code 482913', null],
    ['Confirm with 7kq2m9', null],
    ['Confirm with KQ2MAP', null],
    ['Confirm with KQZMAP', null],
    ['Code AB-482913-CD', null],
    ['Verify using + 482913', null],
    ['Confirm 12:4829', null],
    ['Confirm 4829/12', null],
    ['Confirm 4829.12', null],
    ['Confirm 4829,12', null],
    ['Confirm 4829 USD', null],
    ['Confirm EUR 4829', null],
    ['Confirm 4829%', null],
    ['Confirm 4829 GB', null],
    ['Confirm 4829 pm', null],
    ['Confirm that Monday is 4829', null],
    ['Confirm 4829 on November 1', null],
    ['Confirm with a message about next year 2026', null],
    ['2026 is your PIN', '2026'],
    ['Confirm room number 4829', null],
    ['Your invoice code is 482913', null],
    ['The tracking code: 482913', null],
    ['Your account code is 482913', null],
    ['Invoice code: 482913. Your PIN is 551204.', '551204'],
    ['Confirm #482913', null],
    ['# example code 482913', null],
    ['Confirm card ending in digits shown 4829', null],
    ['Your verification code is 482913. #482913', '482913'],
    ['Your codes are 482913, 551204, or 482913', null],
    ['Your code is 482913. Alternate value 551204.', '482913'],
    ['Your code is 482913, ref ab12cd34', '482913'],
    ['Candidate 482913. 551204 is the login code.', '551204'],
    ['482913 is available. Verification 551204.', '551204'],
    ['482913 verification 551204', null],
    ['Your code is 482913. Your PIN is 551204.', null],
    ['482913', '482913', 'Sign-in confirmation'],
    ['a'.repeat(4097) + ' 482913', null, 'Your code'],
    [fillToCut(' 12345') + '678901', null, 'Your code'],
    [fillToCut(' 482 913') + '5', null, 'Your code'],
    [fillToCut(' G-12345') + '678901', null, 'Your code'],
    [fillToCut(' 12345'), '12345', 'Your code'],
    [fillToCut(' 12345 ') + 'end', '12345', 'Your code'],
];

for (const currency of ['INR', 'GBP', 'Rs', 'Rs.'])
    cases.push([`Confirm ${currency} 5000`, null], [`Confirm 5000 ${currency}`, null]);

for (const [body, expected, title = ''] of cases) {
    const code = findCode(title, body);
    if (code !== expected)
        throw new Error(`findCode(${JSON.stringify(title)}, ${JSON.stringify(body.slice(0, 120))}) returned ${code}, expected ${expected}`);
}

if (!hasCode('VM-EXMPLE', appText) || hasCode('', '[#] OTP AB12CD34/EF'))
    throw new Error('App-read messages should count their codes but not their signatures');

const labels = [
    ...['Copy', ' Copy OTP ', 'COPY code', 'Copy the code', 'Copy passcode', 'Copy PIN', 'Copy one-time password',
        'Copy verification code', 'Copy security code'].map(label => [label, '482913']),
    ['Copy "4046"', '4046'], ['Copy OTP 4046', '4046'], ['copy “0046”', '0046'], ["Copy '12345678'", '12345678'],
    ['Copy ‘123-456’', '123456'], ['Copy code 482 913', '482913'], ['Copy 7KQ2M9', '7KQ2M9'],
    ['Copy G-482913', '482913'], ['Copy 800-555-0123', null], ['Copy 1-800-555-012', null], ['Copy 12-3456', null],
    ['Copy 123456789', null], ['Copy 123', null], ['Copy 7kq2m9', null], ['Copy ABCDE1', null],
    ['Copy XX1234', null], ['Copy “4046"', null], ['Copy link', null], ['Copy text', null], ['Copy address', null],
    ['Mark as read', null], ['Copyright 2026', null], ['Copy link 4046', null],
];
for (const [label, expected] of labels) {
    const code = phoneCopyCode(label, '482913');
    if (code !== expected)
        throw new Error(`phoneCopyCode(${label}) returned ${code}, expected ${expected}`);
}
if (phoneCopyCode('Copy 482-913-5512', '4829135512') !== '4829135512')
    throw new Error('A long code in a label counts when the text has it too');
if (findCode('482913', 'Your verification code') !== null || !hasCode('482913', 'Your verification code'))
    throw new Error('A title that is only a number gets no button, but stays out of notification history');
if (phoneCopyCode('Copy OTP', null) !== null || phoneCopyCode('Copy OTP 4046', null) !== '4046')
    throw new Error('Only a label holding a code can supply a missing code');

const preview = notificationText(' <b>Sign-in &amp; security</b> ', [
    '  https://mail2.example.com:443/path?id=482913 ',
    'Subject &quot;Example&quot;',
    '<img src="example"/>Preview with &lt;3, &#x1F600; and &apos;digits&apos;',
].join('\r\n'));
if (preview !== ' Sign-in & security \nSubject "Example"\nPreview with <3, 😀 and \'digits\'')
    throw new Error(`Unexpected cleaned notification text: ${JSON.stringify(preview)}`);
const recent = new RecentCodes(600);
const added = [['482913', 0], ['482913', 599], ['551204', 599], ['482913', 600]].map(([code, now]) => recent.add(code, now));
if (added.join() !== 'true,false,true,true')
    throw new Error(`RecentCodes returned ${added}`);

if (notificationText(null, undefined) !== '\n' || findCode(null, undefined) !== null)
    throw new Error('Missing title and body should be treated as empty');

print(`Copy code from notifications: ${cases.length} detection cases, ${labels.length} labels and text cleanup PASS`);
