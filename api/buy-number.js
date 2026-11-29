export const config = { runtime: 'nodejs' };

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const { user_id, price_row_id } = req.body;
    if (!user_id || !price_row_id) {
        return res.status(400).json({ success: false, error: 'Missing user_id or price_row_id' });
    }

    const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const FIVESIM_KEY = process.env.FIVESIM_API_KEY;

    const sbHeaders = {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        'Content-Type': 'application/json'
    };

    let debitedAmount = 0;

    try {
        // 1. Fetch authoritative price & 5sim slugs from Supabase
        const priceRes = await fetch(
            `${SUPABASE_URL}/rest/v1/number_country_prices?id=eq.${encodeURIComponent(price_row_id)}&is_active=eq.true&select=*`,
            { headers: sbHeaders }
        );
        const priceRows = await priceRes.json();
        const rule = priceRows?.[0];

        if (!rule) {
            return res.status(404).json({ success: false, error: 'Service/country listing not found in database.' });
        }

        const amountNgn = Number(rule.price_ngn);
        if (!Number.isFinite(amountNgn) || amountNgn <= 0) {
            return res.status(400).json({ success: false, error: 'Invalid price configured in database.' });
        }

        const countrySlug = String(rule.country_id || '').trim().toLowerCase();
        const operatorSlug = String(rule.operator || 'any').trim().toLowerCase();
        const productSlug = String(rule.service_id || '').trim().toLowerCase();

        // 2. Atomically debit user's Supabase balance
        const debitRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/debit_user_balance`, {
            method: 'POST',
            headers: sbHeaders,
            body: JSON.stringify({ p_user_id: user_id, p_amount: amountNgn })
        });

        if (!debitRes.ok) {
            return res.status(400).json({ success: false, error: 'Insufficient wallet balance. Please top up with Paystack.' });
        }
        debitedAmount = amountNgn;

        // 3. Buy number from 5SIM
        const fiveSimUrl = `https://5sim.net/v1/user/buy/activation/${encodeURIComponent(countrySlug)}/${encodeURIComponent(operatorSlug)}/${encodeURIComponent(productSlug)}`;
        const fiveSimRes = await fetch(fiveSimUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${FIVESIM_KEY}`,
                Accept: 'application/json'
            }
        });

        const fiveSimData = await fiveSimRes.json().catch(() => null);

        if (!fiveSimRes.ok || !fiveSimData || !fiveSimData.phone) {
            // Refund user balance immediately if 5SIM fails or is out of stock
            await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                method: 'POST',
                headers: sbHeaders,
                body: JSON.stringify({ p_user_id: user_id, p_amount: debitedAmount })
            });

            return res.status(400).json({
                success: false,
                error: typeof fiveSimData === 'string' ? fiveSimData : (fiveSimData?.message || 'No number available on 5SIM. Balance refunded.')
            });
        }

        // 4. Record order in Supabase purchases table
        const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/purchases`, {
            method: 'POST',
            headers: { ...sbHeaders, Prefer: 'return=representation' },
            body: JSON.stringify({
                user_id,
                quantity: 1,
                total_paid: amountNgn,
                order_type: 'number',
                external_order_id: String(fiveSimData.id),
                phone_number: fiveSimData.phone,
                otp_code: null,
                status: 'waiting_otp',
                is_completed: true,
                metadata: {
                    service_id: productSlug,
                    service_name: rule.service_name || productSlug,
                    country_id: countrySlug,
                    country_name: rule.country_name || countrySlug,
                    operator: fiveSimData.operator || operatorSlug,
                    phone_number: fiveSimData.phone,
                    order_id: String(fiveSimData.id),
                    status: 'waiting_otp'
                }
            })
        });

        const createdRows = await insertRes.json();

        return res.status(200).json({
            success: true,
            order: createdRows?.[0] || null,
            phone_number: fiveSimData.phone,
            order_id: fiveSimData.id
        });
    } catch (err) {
        console.error('buy-number error:', err);
        if (debitedAmount > 0) {
            await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                method: 'POST',
                headers: sbHeaders,
                body: JSON.stringify({ p_user_id: user_id, p_amount: debitedAmount })
            }).catch(() => { });
        }
        return res.status(500).json({ success: false, error: 'Server error while provisioning number.' });
    }
}