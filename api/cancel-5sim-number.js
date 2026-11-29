export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const { purchase_id, external_order_id, user_id } = req.body;
    if (!purchase_id || !external_order_id || !user_id) {
        return res.status(400).json({ success: false, error: 'Missing required fields' });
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
        // 1. Verify order exists and isn't already cancelled
        const pRes = await fetch(
            `${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase_id)}&user_id=eq.${encodeURIComponent(user_id)}&select=*`,
            { headers: sbHeaders }
        );
        const pRows = await pRes.json();
        const order = pRows?.[0];

        if (!order) {
            return res.status(404).json({ success: false, error: 'Order not found.' });
        }
        if (order.status === 'cancelled') {
            return res.status(400).json({ success: false, error: 'Order is already cancelled.' });
        }

        // 2. Cancel on 5SIM
        const cancelRes = await fetch(`https://5sim.net/v1/user/cancel/${encodeURIComponent(external_order_id)}`, {
            headers: {
                Authorization: `Bearer ${FIVESIM_KEY}`,
                Accept: 'application/json'
            }
        });

        if (!cancelRes.ok) {
            const errText = await cancelRes.text();
            return res.status(400).json({
                success: false,
                error: errText || '5SIM rejected cancellation (SMS may have already arrived or hold timer is active).'
            });
        }

        // 3. Refund user balance in Supabase
        const refundAmount = Number(order.total_paid || 0);
        if (refundAmount > 0) {
            await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                method: 'POST',
                headers: sbHeaders,
                body: JSON.stringify({ p_user_id: user_id, p_amount: refundAmount })
            });
        }

        // 4. Mark purchase cancelled in Supabase
        await fetch(`${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase_id)}`, {
            method: 'PATCH',
            headers: sbHeaders,
            body: JSON.stringify({
                status: 'cancelled',
                metadata: { ...(order.metadata || {}), status: 'cancelled' }
            })
        });

        return res.status(200).json({
            success: true,
            refunded: refundAmount,
            message: `Cancelled and refunded ₦${refundAmount.toLocaleString()} to your balance.`
        });
    } catch (err) {
        console.error('cancel-5sim-number error:', err);
        return res.status(500).json({ success: false, error: 'Error cancelling number.' });
    }
}