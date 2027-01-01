CREATE TABLE amenonu_points (id bigint PRIMARY KEY, geom geometry(Point,4326) NOT NULL, amount double precision, time_ms bigint NOT NULL);
CREATE INDEX amenonu_geom ON amenonu_points USING gist (geom);
INSERT INTO amenonu_points SELECT id, ST_SetSRID(ST_MakePoint(139.767125,35.681236),4326),amount,ms FROM (VALUES (1,12,1735689600000),(2,30,1735689601000),(3,NULL,1735689602000),(10,70,1735693200000)) AS t(id,amount,ms);
CREATE VIEW amenonu_3857 AS SELECT id, ST_Transform(geom,3857) AS geom, amount,time_ms FROM amenonu_points;
CREATE VIEW amenonu_bad AS SELECT id, ST_SetSRID(geom,0) AS geom, amount,time_ms FROM amenonu_points;
CREATE VIEW amenonu_dateline AS SELECT id, ST_SetSRID(ST_MakePoint(CASE id WHEN 1 THEN 179.9 WHEN 2 THEN -179.9 ELSE 0 END,0),4326) AS geom, amount,time_ms FROM amenonu_points;
