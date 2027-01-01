CREATE TABLE amenonu_million AS SELECT i AS id, ST_SetSRID(ST_MakePoint(139.7+(i%1000)*0.0001,35.6+(i/1000)*0.0001),4326)::geometry(Point,4326) AS geom, (i%10) AS amount,1735689600000::bigint AS time_ms FROM generate_series(0,999999) i;
ALTER TABLE amenonu_million ADD PRIMARY KEY(id);
CREATE INDEX million_geom ON amenonu_million USING gist (geom);
ANALYZE amenonu_million;
EXPLAIN SELECT id FROM amenonu_million WHERE geom && ST_MakeEnvelope(139.74,35.64,139.741,35.641,4326) ORDER BY id;
