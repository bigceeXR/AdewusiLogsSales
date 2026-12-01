export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { reference, user_id } = body;
    if (!reference || !user_id) {
        return res.status(400).json({ success: false, error: 'Missing reference or user_id' });
    }

    const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY;

    if (!SUPABASE_URL || !SERVICE_KEY || !PAYSTACK_SECRET) {
        return res.status(500).json({ success: false, error: 'Server environment configuration is incomplete.' });
    }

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

        // 2. Ensure user profile row exists
        const customerEmail = paystackData.data?.customer?.email || '';
        await fetch(`${SUPABASE_URL}/rest/v1/profiles?on_conflict=id`, {
            method: 'POST',
            headers: {
                ...sbHeaders,
                Prefer: 'resolution=merge-duplicates,return=minimal'
            },
            body: JSON.stringify({
                id: user_id,
                email: customerEmail,
                balance_ngn: 0
            })
        });

        // 3. Credit balance via SECURITY DEFINER RPC
        const creditRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
            method: 'POST',
            headers: sbHeaders,
            body: JSON.stringify({
                p_user_id: user_id,
                p_amount: creditedNgn
            })
        });

        if (!creditRes.ok) {
            const errText = await creditRes.text();
            return res.status(500).json({
                success: false,
                error: `Failed to update user balance in Supabase: ${errText}`
            });
        }

        const updatedBalance = await creditRes.json();

        return res.status(200).json({
            success: true,
            credited: creditedNgn,
            balance_ngn: Number(updatedBalance ?? creditedNgn)
        });
    } catch (err) {
        console.error('topup-balance error:', err);
        return res.status(500).json({ success: false, error: 'Server error crediting user balance.' });
    }
}