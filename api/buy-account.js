export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

    if (!SUPABASE_URL || !SERVICE_KEY) {
        return res.status(500).json({
            success: false,
            error: 'Missing SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY on server'
        });
    }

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

    let debitedUserId = null;
    let debitedAmount = 0;

    try {
        // 1. Verify authenticated user
        const userRes = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
            headers: {
                apikey: SERVICE_KEY,
                Authorization: `Bearer ${token}`
            }
        });
        if (!userRes.ok) {
            return res.status(401).json({ success: false, error: 'Invalid or expired session' });
        }
        const authUser = await userRes.json();

        // 2. Validate input
        const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
        const { account_id, quantity = 1 } = body;
        const qty = Math.max(1, Math.min(parseInt(quantity, 10) || 1, 50));

        if (!account_id) {
            return res.status(400).json({ success: false, error: 'Missing account_id' });
        }

        // 3. Fetch authoritative price & stock from Supabase `accounts`
        const accRes = await fetch(
            `${SUPABASE_URL}/rest/v1/accounts?id=eq.${encodeURIComponent(account_id)}&active=eq.true&select=id,platform,price_ngn,quantity_available`,
            { headers: sbHeaders }
        );
        if (!accRes.ok) {
            throw new Error(`Failed reading account: ${await accRes.text()}`);
        }

        const accounts = await accRes.json();
        const account = accounts?.[0];
        if (!account) {
            return res.status(404).json({ success: false, error: 'Account not found or inactive' });
        }

        const available = Number(account.quantity_available ?? 0);
        if (!Number.isFinite(available) || available < qty) {
            return res.status(400).json({ success: false, error: `Only ${available} in stock` });
        }

        const unitPrice = Number(account.price_ngn);
        if (!Number.isFinite(unitPrice) || unitPrice <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid account price in database' });
        }

        const totalCost = Number((unitPrice * qty).toFixed(2));

        // 4. Debit balance via SECURITY DEFINER RPC (bypasses direct-update block safely)
        const debitRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/debit_user_balance`, {
            method: 'POST',
            headers: sbHeaders,
            body: JSON.stringify({
                p_user_id: authUser.id,
                p_amount: totalCost
            })
        });

        if (!debitRes.ok) {
            const debitErrText = await debitRes.text();
            return res.status(400).json({
                success: false,
                error: debitErrText.includes('Insufficient') ? 'Insufficient wallet balance' : `Debit failed: ${debitErrText}`
            });
        }

        debitedUserId = authUser.id;
        debitedAmount = totalCost;

        // 5. Insert purchase rows (one per unit so each gets its own credential & decrements stock by 1)
        const rowsToInsert = Array.from({ length: qty }, () => ({
            user_id: authUser.id,
            account_id: account.id,
            total_paid: unitPrice,
            is_completed: true,
            purchased_at: new Date().toISOString()
        }));

        const purchaseRes = await fetch(`${SUPABASE_URL}/rest/v1/purchases`, {
            method: 'POST',
            headers: { ...sbHeaders, Prefer: 'return=representation' },
            body: JSON.stringify(rowsToInsert)
        });

        if (!purchaseRes.ok) {
            const dbErr = await purchaseRes.text();
            // Refund full debited amount via SECURITY DEFINER RPC
            await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                method: 'POST',
                headers: sbHeaders,
                body: JSON.stringify({
                    p_user_id: debitedUserId,
                    p_amount: debitedAmount
                })
            });
            return res.status(400).json({
                success: false,
                error: `Purchase insert failed: ${dbErr}`
            });
        }

        return res.status(200).json({
            success: true,
            platform: account.platform,
            quantity: qty,
            total_paid: totalCost
        });
    } catch (err) {
        console.error('buy-account error:', err);

        if (debitedUserId && debitedAmount > 0) {
            try {
                await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                    method: 'POST',
                    headers: sbHeaders,
                    body: JSON.stringify({
                        p_user_id: debitedUserId,
                        p_amount: debitedAmount
                    })
                });
            } catch (restoreErr) {
                console.error('Failed refunding balance:', restoreErr);
            }
        }

        return res.status(500).json({
            success: false,
            error: err?.message || 'Server error processing purchase'
        });
    }
}