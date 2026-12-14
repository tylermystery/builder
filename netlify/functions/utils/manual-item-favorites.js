const { getDatabase } = require('@netlify/database');

const isSnapshotFavoriteId = itemId => typeof itemId === 'string' && /^(?:(?:manual|ai|solution)-[\w-]{1,140}|public-\d{1,20})$/.test(itemId);

function manualFavoriteSnapshot(id, record) {
    const fields = record?.fields;
    if (record?.id !== id || typeof fields?.Name !== 'string' || !fields.Name.trim()) return null;

    const snapshot = {
        Name: fields.Name.trim().slice(0, 500),
        Description: typeof fields.Description === 'string' ? fields.Description.slice(0, 16000) : '',
        Price: Number.isFinite(Number(fields.Price)) ? Number(fields.Price) : 0,
        ServiceType: 'Custom Item',
        'Item Type': 'Bookable Item',
        Status: 'Available',
        Stores: Array.isArray(fields.Stores) ? fields.Stores.filter(storeId => typeof storeId === 'string' && /^rec[\w]{1,80}$/.test(storeId)).slice(0, 20) : []
    };
    if (['flat rate', 'per person', 'per hour'].includes(fields['Pricing Type'])) {
        snapshot['Pricing Type'] = fields['Pricing Type'];
    }
    return { id, fields: snapshot, isManual: id.startsWith('manual-') };
}

async function listManualFavorites(userId) {
    const { rows } = await getDatabase().pool.query(
        'SELECT record FROM manual_item_favorites WHERE user_id = $1 ORDER BY created_at DESC, item_id',
        [userId]
    );
    return rows.map(row => row.record);
}

async function setManualFavorite(userId, itemId, liked, snapshot) {
    const pool = getDatabase().pool;
    if (!liked) {
        await pool.query('DELETE FROM manual_item_favorites WHERE user_id = $1 AND item_id = $2', [userId, itemId]);
        return { success: true, liked: false };
    }

    const { rows } = await pool.query(`INSERT INTO manual_item_favorites (user_id, item_id, record)
        VALUES ($1, $2, $3::jsonb)
        ON CONFLICT (user_id, item_id) DO UPDATE SET record = EXCLUDED.record
        RETURNING record`, [userId, itemId, JSON.stringify(snapshot)]);
    return { success: true, liked: true, record: rows[0].record };
}

module.exports = { isSnapshotFavoriteId, manualFavoriteSnapshot, listManualFavorites, setManualFavorite };
