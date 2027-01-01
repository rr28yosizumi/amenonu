CREATE TABLE atlas_datasets (
  dataset_id varchar(128) COLLATE "C" PRIMARY KEY,
  grid_header jsonb NOT NULL,
  source_revision varchar(255),
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE atlas_cells (
  dataset_id varchar(128) COLLATE "C" NOT NULL,
  cell_id varchar(64) NOT NULL,
  cell_value double precision,
  geom geometry(Geometry,4326) NOT NULL,
  PRIMARY KEY (dataset_id, cell_id),
  FOREIGN KEY (dataset_id) REFERENCES atlas_datasets(dataset_id)
);
CREATE INDEX atlas_cells_geom ON atlas_cells USING gist (geom);
