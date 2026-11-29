export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const { reference, user_id } = req.body;
    if (!reference || !user_id) {
        return res.status(400).json({ success: false, error: 'Missing reference or user_id' });
    }

    const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;

    try {
        const paystackRes = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
            headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` }
        });
        const paystackData = await paystackRes.json();

        if (!paystackData.status || paystackData.data?.status !== 'success') {
            return res.status(400).json({ success: false, error: 'Paystack payment not verified.' });
        }

        const creditedNgn = Number(paystackData.data.amount) / 100;

        const credRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
            method: 'POST',
            headers: {
                apikey: SERVICE_KEY,
                Authorization: `Bearer ${SERVICE_KEY}`,
                'Content-Type': 'application/json'
            },
            body: JSON.stringify({ p_user_id: user_id, p_amount: creditedNgn })
        });

        if (!credRes.ok) {
            return res.status(500).json({ success: false, error: 'Failed to credit balance in database.' });
        }

        const newBalance = await credRes.json();
        return res.status(200).json({ success: true, credited: creditedNgn, balance_ngn: newBalance });
    } catch (err) {
        console.error('topup-balance error:', err);
        return res.status(500).json({ success: false, error: 'Server error crediting balance.' });
    }
}