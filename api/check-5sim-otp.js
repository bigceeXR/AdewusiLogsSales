export const config = { runtime: 'nodejs' };

const TWENTY_MINUTES_MS = 20 * 60 * 1000;
const EXPIRED_5SIM_STATUSES = ['CANCELED', 'CANCELLED', 'TIMEOUT', 'EXPIRED', 'FINISHED'];
const TIMEOUT_NOTE = 'auto cancelled and refunded due to timeout';
const MANUAL_NOTE = 'Cancelled & refunded to wallet balance';

async function getCartRefundState({ supabaseUrl, sbHeaders, purchaseId }) {
    const res = await fetch(
        `${supabaseUrl}/rest/v1/cart_items?id=eq.${encodeURIComponent(purchaseId)}&select=id,is_refunded`,
        { headers: sbHeaders }
    );
    if (!res.ok) {
        throw new Error(`Failed to verify cart_items state (${res.status})`);
    }
    const rows = await res.json();
    const row = Array.isArray(rows) ? rows[0] : null;
    return row ? String(row.is_refunded || '').trim().toLowerCase() : null;
}

function isOrderTimedOut(order, fiveSimStatus) {
    const upperStatus = String(fiveSimStatus || '').toUpperCase();
    if (['CANCELED', 'CANCELLED', 'TIMEOUT', 'EXPIRED'].includes(upperStatus)) {
        return true;
    }

    const expiresAt = order?.metadata?.expires_at ? Date.parse(order.metadata.expires_at) : NaN;
    if (Number.isFinite(expiresAt) && Date.now() >= expiresAt) {
        return true;
    }

    const purchasedAt = order?.purchased_at ? Date.parse(order.purchased_at) : NaN;
    if (Number.isFinite(purchasedAt) && Date.now() - purchasedAt >= TWENTY_MINUTES_MS) {
        return true;
    }

    return false;
}

async function autoCancelForTimeout({ supabaseUrl, sbHeaders, order, fiveSimStatus }) {
    const cartState = await getCartRefundState({
        supabaseUrl,
        sbHeaders,
        purchaseId: order.id
    });

    const canRefund =
        cartState === 'pending' &&
        order.status !== 'cancelled' &&
        order.metadata?.auto_cancelled_timeout !== true;

    const refundAmount = Number(order.total_paid || 0);

    if (canRefund && refundAmount > 0 && order.user_id) {
        await fetch(`${supabaseUrl}/rest/v1/rpc/credit_user_balance`, {
            method: 'POST',
            headers: sbHeaders,
            body: JSON.stringify({ p_user_id: order.user_id, p_amount: refundAmount })
        });
    }

    const updatedMeta = {
        ...(order.metadata || {}),
        status: 'cancelled',
        auto_cancelled_timeout: true,
        cancel_reason: TIMEOUT_NOTE,
        five_sim_status: fiveSimStatus || 'TIMEOUT'
    };

    // Updating status to 'cancelled' fires the SQL trigger to set cart_items.is_refunded = 'refunded'
    await fetch(`${supabaseUrl}/rest/v1/purchases?id=eq.${encodeURIComponent(order.id)}`, {
        method: 'PATCH',
        headers: sbHeaders,
        body: JSON.stringify({
            status: 'cancelled',
            is_completed: false,
            metadata: updatedMeta
        })
    });

    return {
        refunded: canRefund ? refundAmount : 0,
        note: TIMEOUT_NOTE,
        metadata: updatedMeta
    };
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const { purchase_id, external_order_id } = req.body || {};
    if (!purchase_id || !external_order_id) {
        return res.status(400).json({ success: false, error: 'Missing purchase_id or external_order_id' });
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
            `${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase_id)}&select=*`,
            { headers: sbHeaders }
        );
        const pRows = await pRes.json();
        const order = pRows?.[0] || null;

        if (order?.status === 'cancelled') {
            const note =
                order.metadata?.cancel_reason ||
                (order.metadata?.auto_cancelled_timeout ? TIMEOUT_NOTE : MANUAL_NOTE);
            return res.status(200).json({
                success: true,
                otp: null,
                status: 'cancelled',
                auto_cancelled: Boolean(order.metadata?.auto_cancelled_timeout),
                note,
                message: note
            });
        }

        const checkRes = await fetch(
            `https://5sim.net/v1/user/check/${encodeURIComponent(external_order_id)}`,
            {
                headers: {
                    Authorization: `Bearer ${FIVESIM_KEY}`,
                    Accept: 'application/json'
                }
            }
        );

        const orderData = await checkRes.json();
        const smsList = Array.isArray(orderData?.sms) ? orderData.sms : [];
        const latestSms = smsList[0] || null;
        const otpValue = latestSms?.code || latestSms?.text || null;

        if (otpValue) {
            const nextMeta = {
                ...(order?.metadata || {}),
                otp_code: String(otpValue),
                raw_sms: latestSms?.text || String(otpValue),
                status: 'received'
            };

            // Updating status to 'received' fires the SQL trigger to set cart_items.is_refunded = 'completed'
            await fetch(`${SUPABASE_URL}/rest/v1/purchases?id=eq.${encodeURIComponent(purchase_id)}`, {
                method: 'PATCH',
                headers: sbHeaders,
                body: JSON.stringify({
                    otp_code: String(otpValue),
                    status: 'received',
                    metadata: nextMeta
                })
            });

            return res.status(200).json({
                success: true,
                otp: String(otpValue),
                status: 'received'
            });
        }

        if (order && isOrderTimedOut(order, orderData?.status)) {
            const result = await autoCancelForTimeout({
                supabaseUrl: SUPABASE_URL,
                sbHeaders,
                order,
                fiveSimStatus: orderData?.status
            });

            return res.status(200).json({
                success: true,
                otp: null,
                status: 'cancelled',
                auto_cancelled: true,
                note: result.note,
                message: result.note
            });
        }

        const rawStatus = String(orderData?.status || 'PENDING').toUpperCase();
        return res.status(200).json({
            success: true,
            otp: null,
            status: EXPIRED_5SIM_STATUSES.includes(rawStatus) ? rawStatus : (orderData?.status || 'PENDING')
        });
    } catch (err) {
        console.error('check-5sim-otp error:', err);
        return res.status(500).json({ success: false, error: 'Failed to check OTP' });
    }
}
