-- Ideas are private until their author shares them.
--
-- Adding an idea to a plan used to copy it to the store's public ideas without asking.
-- Those copies become 'private': only their author sees them, and sharing one puts it
-- back. Nothing is deleted. Left as they are:
--   * items in a store's catalog, or that a store once put there itself
--   * ideas a store has scheduled or delivered
--   * tasks someone sent to a store with "Suggest Catalog Item" (always a deliberate press)
--   * the containers that hold reactions and comments for a store's own items
UPDATE public_items
   SET catalog_status = 'private'
 WHERE catalog_item_id IS NULL
   AND catalog_status IN ('none', 'pending', 'recommended')
   AND published_at IS NULL
   AND scheduled_for IS NULL
   AND delivered_at IS NULL
   AND (origin_item_id IS NULL OR origin_item_id NOT LIKE 'task-%');
