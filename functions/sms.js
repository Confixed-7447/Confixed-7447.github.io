// Sends the OTP to the dealer's phone.
// Cloudflare cannot send SMS by itself, so connect an SMS provider
// (MSG91, Fast2SMS, Twilio, etc.). For India, the OTP message template
// usually has to be registered (DLT) with the provider first.
export async function sendOtp(env, phone, otp) {
  // Local testing only. NEVER set DEV_MODE=true on the live site.
  if (env.DEV_MODE === 'true') {
    console.log(`[DEV] OTP for ${phone}: ${otp}`);
    return { devOtp: otp };
  }
  if (!env.SMS_API_URL || !env.SMS_API_KEY) {
    throw new Error('SMS provider is not configured');
  }
  // Adjust URL, headers and body to match your provider's API documentation.
  const res = await fetch(env.SMS_API_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.SMS_API_KEY}` },
    body: JSON.stringify({
      to: '91' + phone,
      message: `Your ConFixed dealer login OTP is ${otp}. It is valid for 5 minutes. Do not share it.`,
    }),
  });
  if (!res.ok) throw new Error('SMS provider error ' + res.status);
  return {};
}
