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

    const sbHeaders = {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json'
    };

    try {
        // 1. Verify payment with Paystack
        const paystackRes = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
            headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` }
        });
        const paystackData = await paystackRes.json();

        if (!paystackData.status || paystackData.data?.status !== 'success') {
            return res.status(400).json({ success: false, error: 'Paystack payment not verified.' });
        }

        const creditedNgn = Number(paystackData.data.amount) / 100;
        if (!Number.isFinite(creditedNgn) || creditedNgn <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid payment amount.' });
        }

        // 2. Fetch current user row by UUID and add balance_ngn
        const userRes = await fetch(
            `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user_id)}&select=id,balance_ngn`,
            { headers: sbHeaders }
        );
        const profiles = await userRes.json();
        const userRow = profiles?.[0];

        if (!userRow) {
            return res.status(404).json({ success: false, error: 'User profile not found.' });
        }

        const currentBalance = Number(userRow.balance_ngn || 0);
        const updatedBalance = Number((currentBalance + creditedNgn).toFixed(2));

        const patchRes = await fetch(
            `${SUPABASE_URL}/rest/v1/profiles?id=eq.${encodeURIComponent(user_id)}`,
            {
                method: 'PATCH',
                headers: { ...sbHeaders, Prefer: 'return=representation' },
                body: JSON.stringify({ balance_ngn: updatedBalance })
            }
        );

        if (!patchRes.ok) {
            return res.status(500).json({ success: false, error: 'Failed to update user balance in Supabase.' });
        }

        return res.status(200).json({
            success: true,
            credited: creditedNgn,
            balance_ngn: updatedBalance
        });
    } catch (err) {
        console.error('topup-balance error:', err);
        return res.status(500).json({ success: false, error: 'Server error crediting user balance.' });
    }
}