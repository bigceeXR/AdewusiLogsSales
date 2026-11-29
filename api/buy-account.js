export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : null;
    if (!token) {
        return res.status(401).json({ success: false, error: 'Unauthorized' });
    }

    const sbHeaders = {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json'
    };

    try {
        // 1. Verify authenticated user from token
        const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
            headers: {
                apikey: SERVICE_KEY,
                Authorization: `Bearer ${token}`
            }
        });
        if (!userRes.ok) {
            return res.status(401).json({ success: false, error: 'Invalid session' });
        }
        const authUser = await userRes.json();

        const { account_id, quantity = 1 } = req.body || {};
        const qty = Math.max(1, Math.min(parseInt(quantity, 10) || 1, 50));
        if (!account_id) {
            return res.status(400).json({ success: false, error: 'Missing account_id' });
        }

        // 2. Fetch authoritative price & stock from Supabase `accounts` table
        const accRes = await fetch(
            `${SUPABASE_URL}/rest/v1/accounts?id=eq.${encodeURIComponent(account_id)}&active=eq.true&select=id,platform,price_ngn,quantity_available`,
            { headers: sbHeaders }
        );
        const accounts = await accRes.json();
        const account = accounts?.[0];

        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found or inactive' });
        }

        const available = Number(account.quantity_available || 0);
        if (available < qty) {
            return res.status(400).json({ success: false, error: `Only ${available} in stock` });
        }

        const unitPrice = Number(account.price_ngn);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid account price in database' });
        }

        const totalCost = Number((unitPrice * qty).toFixed(2));

        // 3. Atomically debit user balance in Supabase
        const debitRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/debit_user_balance`, {
            method: 'POST',
            headers: sbHeaders,
            body: JSON.stringify({
                p_user_id: authUser.id,
                p_amount: totalCost
            })
        });

        if (!debitRes.ok) {
            const errText = await debitRes.text();
            return res.status(400).json({
                success: false,
                error: errText.includes('insufficient') ? 'Insufficient wallet balance' : 'Could not debit balance'
            });
        }

        // 4. Decrement stock in `accounts`
        const newQty = available - qty;
        await fetch(`${SUPABASE_URL}/rest/v1/accounts?id=eq.${encodeURIComponent(account.id)}`, {
            method: 'PATCH',
            headers: sbHeaders,
            body: JSON.stringify({ quantity_available: newQty })
        });

        // 5. Log purchase in `purchases`
        await fetch(`${SUPABASE_URL}/rest/v1/purchases`, {
            method: 'POST',
            headers: { ...sbHeaders, Prefer: 'return=representation' },
            body: JSON.stringify({
                user_id: authUser.id,
                account_id: account.id,
                total_paid: totalCost,
                is_completed: true,
                purchased_at: new Date().toISOString()
            })
        });
        if (!purchaseRes.ok) {
            const errText = await purchaseRes.text();
            console.error('Failed to insert purchase:', errText);
            return res.status(400).json({ success: false, error: errText });
        }
        return res.status(200).json({
            success: true,
            platform: account.platform,
            quantity: qty,
            total_paid: totalCost
        });
    } catch (err) {
        console.error('buy-account error:', err);
        return res.status(500).json({ success: false, error: 'Server error processing purchase' });
    }
}