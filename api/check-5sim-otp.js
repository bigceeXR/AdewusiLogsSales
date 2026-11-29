export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const { purchase_id, external_order_id } = req.body;
    if (!purchase_id || !external_order_id) {
        return res.status(400).json({ success: false, error: 'Missing purchase_id or external_order_id' });
    }

    const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const FIVESIM_KEY = process.env.FIVESIM_API_KEY;

    const sbHeaders = {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json'
    };

    try {
        const checkRes = await fetch(`https://5sim.net/v1/user/check/${encodeURIComponent(external_order_id)}`, {
            headers: {
                Authorization: `Bearer ${FIVESIM_KEY}`,
                Accept: 'application/json'
            }
        });

        const orderData = await checkRes.json();
        const smsList = Array.isArray(orderData?.sms) ? orderData.sms : [];
        const latestSms = smsList[0] || null;
        const otpValue = latestSms?.code || latestSms?.text || null;

        if (otpValue) {
            await fetch(`${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase_id)}`, {
                method: 'PATCH',
                headers: sbHeaders,
                body: JSON.stringify({
                    otp_code: String(otpValue),
                    status: 'received',
                    metadata: {
                        otp_code: String(otpValue),
                        raw_sms: latestSms?.text || String(otpValue),
                        status: 'received'
                    }
                })
            });

            return res.status(200).json({
                success: true,
                otp: String(otpValue),
                status: 'received'
            });
        }

        return res.status(200).json({
            success: true,
            otp: null,
            status: orderData?.status || 'PENDING'
        });
    } catch (err) {
        console.error('check-5sim-otp error:', err);
        return res.status(500).json({ success: false, error: 'Failed to check OTP from 5SIM' });
    }
}