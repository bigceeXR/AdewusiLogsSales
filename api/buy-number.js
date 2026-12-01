export const config = { runtime: 'nodejs' };

async function getCheapestOperators(countrySlug, productSlug, preferredOperator) {
    // If a specific operator (other than 'any' or 'all') is configured, prioritize it first,
    // then fall back to all available providers sorted by lowest cost.
    const hasSpecificOperator =
        preferredOperator && !['any', 'all', ''].includes(preferredOperator);

    const candidates = [];

    try {
        const pricesUrl = `https://5sim.net/v1/guest/prices?country=${encodeURIComponent(countrySlug)}&product=${encodeURIComponent(productSlug)}`;
        const pricesRes = await fetch(pricesUrl, {
            method: 'GET',
            headers: { Accept: 'application/json' }
        });

        if (pricesRes.ok) {
            const pricesJson = await pricesRes.json();
            // Response shape is typically: { [country]: { [product]: { [operator]: { cost, count, rate } } } }
            const countryMap = pricesJson?.[countrySlug] || pricesJson?.[Object.keys(pricesJson || {})[0]] || {};
            const productMap = countryMap?.[productSlug] || {};

            for (const [opName, info] of Object.entries(productMap)) {
                if (!info || typeof info !== 'object') continue;
                const count = Number(info.count ?? 0);
                const cost = Number(info.cost ?? Infinity);
                if (count > 0 && Number.isFinite(cost) && cost > 0) {
                    candidates.push({
                        operator: String(opName).toLowerCase(),
                        cost,
                        count
                    });
                }
            }

            // Sort from cheapest provider to most expensive
            candidates.sort((a, b) => a.cost - b.cost);
        }
    } catch (err) {
        console.warn('Failed fetching 5SIM provider prices, falling back to default:', err);
    }

    if (hasSpecificOperator) {
        const idx = candidates.findIndex(c => c.operator === preferredOperator);
        if (idx > 0) {
            const [picked] = candidates.splice(idx, 1);
            candidates.unshift(picked);
        } else if (idx === -1) {
            candidates.unshift({ operator: preferredOperator, cost: Infinity, count: 1 });
        }
    }

    if (candidates.length === 0) {
        candidates.push({ operator: hasSpecificOperator ? preferredOperator : 'any', cost: Infinity, count: 1 });
    }

    return candidates;
}

export default async function handler(req, res) {
    if (req.method !== 'POST') {
        return res.status(405).json({ success: false, error: 'Method not allowed' });
    }

    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
    const { user_id, price_row_id } = body;

    if (!user_id || !price_row_id) {
        return res.status(400).json({ success: false, error: 'Missing user_id or price_row_id' });
    }

    const SUPABASE_URL = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
    const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
    const FIVESIM_KEY = process.env.FIVESIM_API_KEY;

    if (!SUPABASE_URL || !SERVICE_KEY || !FIVESIM_KEY) {
        return res.status(500).json({
            success: false,
            error: 'Server environment configuration is incomplete.'
        });
    }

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
        const preferredOperator = String(rule.operator || 'any').trim().toLowerCase();
        const productSlug = String(rule.service_id || '').trim().toLowerCase();

        // 2. Find all providers on 5SIM and order by lowest cost
        const rankedProviders = await getCheapestOperators(countrySlug, productSlug, preferredOperator);

        // 3. Atomically debit user's Supabase balance
        const debitRes = await fetch(`${SUPABASE_URL}/rest/v1/rpc/debit_user_balance`, {
            method: 'POST',
            headers: sbHeaders,
            body: JSON.stringify({ p_user_id: user_id, p_amount: amountNgn })
        });

        if (!debitRes.ok) {
            return res.status(400).json({ success: false, error: 'Insufficient wallet balance. Please top up with Paystack.' });
        }
        debitedAmount = amountNgn;

        // 4. Buy number from the cheapest available 5SIM provider (trying next cheapest if one fails)
        let fiveSimData = null;
        let lastErrorText = 'No number available on 5SIM.';

        for (const provider of rankedProviders) {
            const fiveSimUrl = `https://5sim.net/v1/user/buy/activation/${encodeURIComponent(countrySlug)}/${encodeURIComponent(provider.operator)}/${encodeURIComponent(productSlug)}`;
            const fiveSimRes = await fetch(fiveSimUrl, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${FIVESIM_KEY}`,
                    Accept: 'application/json'
                }
            });

            const rawText = await fiveSimRes.text();
            let parsed = null;
            try {
                parsed = JSON.parse(rawText);
            } catch {
                parsed = rawText;
            }

            if (fiveSimRes.ok && parsed && typeof parsed === 'object' && parsed.phone) {
                fiveSimData = parsed;
                break;
            }

            lastErrorText =
                typeof parsed === 'string'
                    ? parsed
                    : (parsed?.message || `Provider ${provider.operator} unavailable`);
        }

        if (!fiveSimData || !fiveSimData.phone) {
            // Refund user balance immediately if 5SIM fails or is out of stock/balance
            await fetch(`${SUPABASE_URL}/rest/v1/rpc/credit_user_balance`, {
                method: 'POST',
                headers: sbHeaders,
                body: JSON.stringify({ p_user_id: user_id, p_amount: debitedAmount })
            });

            return res.status(400).json({
                success: false,
                error: `${lastErrorText}. Balance refunded.`
            });
        }

        // 5. Record order in Supabase purchases table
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
                    operator: fiveSimData.operator || rankedProviders[0]?.operator || 'any',
                    provider_cost: fiveSimData.price ?? rankedProviders[0]?.cost ?? null,
                    phone_number: fiveSimData.phone,
                    order_id: String(fiveSimData.id),
                    status: 'waiting_otp'
                }
            })
        });

        if (!insertRes.ok) {
            const insertErr = await insertRes.text();
            throw new Error(`Failed saving number order: ${insertErr}`);
        }

        const createdRows = await insertRes.json();

        return res.status(200).json({
            success: true,
            order: createdRows?.[0] || null,
            phone_number: fiveSimData.phone,
            order_id: fiveSimData.id,
            operator: fiveSimData.operator || rankedProviders[0]?.operator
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