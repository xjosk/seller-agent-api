CREATE TYPE article_status AS ENUM ('available', 'reserved', 'sold');
CREATE TYPE mobile_carrier AS ENUM ('unlocked', 'at&t', 'telcel', 'movistar', 'other');
CREATE TYPE sim_type AS ENUM ('esim', 'sim_tray', 'both');
CREATE TYPE storage_type AS ENUM ('ssd', 'hdd', 'emmc');
CREATE TYPE connectivity_type AS ENUM ('bluetooth', 'wifi', 'both');

CREATE TABLE article_types (
  code TEXT PRIMARY KEY
);

INSERT INTO article_types (code) VALUES
  ('cell_phone'),
  ('computer'),
  ('smart_glasses');

CREATE SEQUENCE article_id_seq AS BIGINT;

CREATE TABLE articles (
  id BIGINT NOT NULL DEFAULT nextval('article_id_seq') PRIMARY KEY,
  type TEXT NOT NULL REFERENCES article_types(code),
  brand VARCHAR(50) NOT NULL,
  product_line VARCHAR(50),
  generation VARCHAR(20),
  model VARCHAR(100) NOT NULL,
  variant VARCHAR(50),
  description TEXT,
  price_mxn NUMERIC(10,2) NOT NULL CHECK (price_mxn > 0),
  status article_status NOT NULL DEFAULT 'available',
  images JSONB NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(images) = 'array')
    CHECK (jsonb_array_length(images) <= 10),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE FUNCTION reject_direct_article_insert() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Direct inserts into articles are not allowed' USING ERRCODE = '45000';
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION validate_article_type() RETURNS trigger AS $$
BEGIN
  IF NEW.type IS DISTINCT FROM TG_ARGV[0] THEN
    RAISE EXCEPTION 'Article type must be %', TG_ARGV[0] USING ERRCODE = '45000';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE FUNCTION set_updated_at() RETURNS trigger AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER articles_reject_direct_insert
BEFORE INSERT ON articles
FOR EACH ROW EXECUTE FUNCTION reject_direct_article_insert();

CREATE TABLE cell_phone_articles (
  storage_gb SMALLINT,
  ram_gb SMALLINT,
  carrier mobile_carrier,
  is_factory_unlocked BOOLEAN NOT NULL DEFAULT FALSE,
  sim_type sim_type,
  battery_percentage SMALLINT CHECK (battery_percentage BETWEEN 0 AND 100),
  screen_size_inches NUMERIC(3,1),
  PRIMARY KEY (id),
  FOREIGN KEY (type) REFERENCES article_types(code)
) INHERITS (articles);

CREATE INDEX cell_phone_articles_status_idx ON cell_phone_articles (status);
CREATE INDEX cell_phone_articles_brand_model_idx ON cell_phone_articles (brand, model);
CREATE INDEX cell_phone_articles_created_at_id_idx ON cell_phone_articles (created_at, id);

CREATE TRIGGER cell_phone_articles_validate_insert_type
BEFORE INSERT ON cell_phone_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('cell_phone');

CREATE TRIGGER cell_phone_articles_validate_update_type
BEFORE UPDATE OF type ON cell_phone_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('cell_phone');

CREATE TRIGGER cell_phone_articles_set_updated_at
BEFORE UPDATE ON cell_phone_articles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE computer_articles (
  ram_gb SMALLINT,
  storage_gb INTEGER,
  storage_type storage_type,
  processor VARCHAR(100),
  gpu VARCHAR(100),
  screen_size_inches NUMERIC(3,1),
  operating_system VARCHAR(50),
  model_year SMALLINT,
  battery_cycles SMALLINT,
  battery_percentage SMALLINT CHECK (battery_percentage BETWEEN 0 AND 100),
  PRIMARY KEY (id),
  FOREIGN KEY (type) REFERENCES article_types(code)
) INHERITS (articles);

CREATE INDEX computer_articles_status_idx ON computer_articles (status);
CREATE INDEX computer_articles_brand_model_idx ON computer_articles (brand, model);
CREATE INDEX computer_articles_created_at_id_idx ON computer_articles (created_at, id);

CREATE TRIGGER computer_articles_validate_insert_type
BEFORE INSERT ON computer_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('computer');

CREATE TRIGGER computer_articles_validate_update_type
BEFORE UPDATE OF type ON computer_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('computer');

CREATE TRIGGER computer_articles_set_updated_at
BEFORE UPDATE ON computer_articles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE TABLE article_image_deletions (
  storage_key TEXT PRIMARY KEY,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE smart_glasses_articles (
  connectivity connectivity_type,
  has_integrated_camera BOOLEAN NOT NULL DEFAULT FALSE,
  camera_resolution VARCHAR(20),
  battery_mah SMALLINT,
  battery_life_hours NUMERIC(3,1),
  storage_gb SMALLINT,
  has_audio BOOLEAN NOT NULL DEFAULT TRUE,
  PRIMARY KEY (id),
  FOREIGN KEY (type) REFERENCES article_types(code)
) INHERITS (articles);

CREATE INDEX smart_glasses_articles_status_idx ON smart_glasses_articles (status);
CREATE INDEX smart_glasses_articles_brand_model_idx ON smart_glasses_articles (brand, model);
CREATE INDEX smart_glasses_articles_created_at_id_idx ON smart_glasses_articles (created_at, id);

CREATE TRIGGER smart_glasses_articles_validate_insert_type
BEFORE INSERT ON smart_glasses_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('smart_glasses');

CREATE TRIGGER smart_glasses_articles_validate_update_type
BEFORE UPDATE OF type ON smart_glasses_articles
FOR EACH ROW EXECUTE FUNCTION validate_article_type('smart_glasses');

CREATE TRIGGER smart_glasses_articles_set_updated_at
BEFORE UPDATE ON smart_glasses_articles
FOR EACH ROW EXECUTE FUNCTION set_updated_at();
