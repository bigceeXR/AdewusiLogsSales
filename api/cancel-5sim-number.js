export const config = { runtime: 'nodejs' };

const TWENTY_MINUTES_MS = 20 * 60 * 1000;
const TIMEOUT_NOTE = 'auto cancelled and refunded due to timeout';
const MANUAL_NOTE = 'Cancelled & refunded to wallet balance';

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const { purchase_id, external_order_id, user_id } = req.body || {};
    if (!purchase_id || !external_order_id || !user_id) {
        return res.status(400).json({ success: false, error: 'Missing required fields' });
    }

    const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const FIVESIM_KEY = process.env.FIVESIM_API_KEY;

    const sbHeaders = {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json'
    };

    try {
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
            const existingNote =
                order.metadata?.cancel_reason ||
                (order.metadata?.auto_cancelled_timeout ? TIMEOUT_NOTE : MANUAL_NOTE);
            return res.status(400).json({ success: false, error: existingNote });
        }

        const purchasedAt = order.purchased_at ? Date.parse(order.purchased_at) : NaN;
        const pastTwentyMins =
            Number.isFinite(purchasedAt) && Date.now() - purchasedAt >= TWENTY_MINUTES_MS;

        let isTimeout = pastTwentyMins;

        if (!pastTwentyMins) {
            const cancelRes = await fetch(
                `https://5sim.net/v1/user/cancel/${encodeURIComponent(external_order_id)}`,
                {
                    headers: {
                        Authorization: `Bearer ${FIVESIM_KEY}`,
                        Accept: 'application/json'
                    }
                }
            );

            if (!cancelRes.ok) {
                const errText = await cancelRes.text();
                const lowerErr = errText.toLowerCase();

                // If 5SIM says it's already expired/timed-out/cancelled, treat as timeout
                if (
                    lowerErr.includes('timeout') ||
                    lowerErr.includes('expired') ||
                    lowerErr.includes('cancel') ||
                    lowerErr.includes('time')
                ) {
                    isTimeout = true;
                } else {
                    return res.status(400).json({
                        success: false,
                        error: errText || '5SIM rejected cancellation (SMS may have already arrived or hold timer is active).'
                    });
                }
            }
        } else {
            // Best-effort cancel call on 5SIM when past 20 minutes
            await fetch(`https://5sim.net/v1/user/cancel/${encodeURIComponent(external_order_id)}`, {
                headers: {
                    Authorization: `Bearer ${FIVESIM_KEY}`,
                    Accept: 'application/json'
                }
            }).catch(() => { });
        }

        const refundAmount = Number(order.total_paid || 0);
        if (refundAmount > 0) {
            await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                method: 'POST',
                headers: sbHeaders,
                body: JSON.stringify({ p_user_id: user_id, p_amount: refundAmount })
            });
        }

        const note = isTimeout ? TIMEOUT_NOTE : MANUAL_NOTE;
        const nextMeta = {
            ...(order.metadata || {}),
            status: 'cancelled',
            auto_cancelled_timeout: isTimeout,
            cancel_reason: note
        };

        await fetch(`${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase_id)}`, {
            method: 'PATCH',
            headers: sbHeaders,
            body: JSON.stringify({
                status: 'cancelled',
                is_completed: false,
                metadata: nextMeta
            })
        });

        return res.status(200).json({
            success: true,
            refunded: refundAmount,
            auto_cancelled: isTimeout,
            note,
            message: isTimeout
                ? `${note} (₦${refundAmount.toLocaleString()}).`
                : `${note} (₦${refundAmount.toLocaleString()}).`
        });
    } catch (err) {
        console.error('cancel-5sim-number error:', err);
        return res.status(500).json({ success: false, error: 'Error cancelling number.' });
    }
}