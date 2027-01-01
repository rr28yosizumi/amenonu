CREATE TABLE amenonu_points (id bigint PRIMARY KEY, geom POINT NOT NULL SRID 4326, amount DOUBLE, time_ms bigint NOT NULL, SPATIAL INDEX amenonu_geom (geom)) ENGINE=InnoDB;
SET @p=ST_GeomFromText('POINT(139.767125 35.681236)',4326,'axis-order=long-lat');
INSERT INTO amenonu_points VALUES (1,@p,12,1735689600000),(2,@p,30,1735689601000),(3,@p,NULL,1735689602000),(10,@p,70,1735693200000);
CREATE VIEW amenonu_bad AS SELECT id, ST_SRID(geom,0) AS geom, amount,time_ms FROM amenonu_points;
CREATE VIEW amenonu_dateline AS SELECT id, ST_GeomFromText(CASE id WHEN 1 THEN 'POINT(179.9 0)' WHEN 2 THEN 'POINT(-179.9 0)' ELSE 'POINT(0 0)' END,4326,'axis-order=long-lat') AS geom,amount,time_ms FROM amenonu_points;
CREATE TABLE amenonu_unindexed LIKE amenonu_points;
ALTER TABLE amenonu_unindexed DROP INDEX amenonu_geom;
INSERT INTO amenonu_unindexed SELECT * FROM amenonu_points;
