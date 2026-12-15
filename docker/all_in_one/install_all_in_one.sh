#!/bin/sh
set -a
. "$(dirname "$0")/VERSIONS"
set +a
docker stop portable_ecotaxafront
docker stop portable_ecotaxaback
docker stop portable_ecotaxagpuback
docker rm portable_ecotaxafront
docker rm portable_ecotaxaback
docker rm portable_ecotaxagpuback
docker rmi "ecotaxa/ecotaxa_front:${ECOTAXA_FRONT_VERSION}"
docker rmi "ecotaxa/ecotaxa_back:${ECOTAXA_BACK_VERSION}"
docker rmi "ecotaxa/ecotaxa_ml_back:${ECOTAXA_ML_BACK_VERSION}"
docker-compose -f docker-compose.yml -p portable up -d  &&
sleep 5s &&
docker exec -i portable_pgdb_1 psql -U postgres -h localhost -c "create DATABASE ecotaxa WITH OWNER=postgres ENCODING='UTF8' TEMPLATE=template0 LC_CTYPE='C' LC_COLLATE='C' CONNECTION LIMIT=-1;" &&
docker start portable_ecotaxaback  &&
#docker exec -i portable_ecotaxaback bash -c "PYTHONPATH=. python cmds/manage.py db create --password mysecretpassword --db-name ecotaxa" &&
echo " db created" &&
sleep 5s &&
docker exec -i portable_ecotaxaback bash -c "PYTHONPATH=. python cmds/manage.py db build" &&
#replace adminstrator by a "valid" email
sleep 5s &&
docker exec -i portable_pgdb_1 psql -U postgres -h localhost -d ecotaxa -c "UPDATE users SET email='administrator@mail.test', password='Ecotaxa?1' WHERE id=1;"  &&
echo "connect with administrator@mail.test" &&
docker stop portable_ecotaxaback &&
echo " end install" &&
docker-compose  -f docker-compose.yml -p portable up &&
echo "http://localhost:8088"