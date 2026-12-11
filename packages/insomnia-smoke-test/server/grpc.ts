// inspiration: https://github.com/grpc/grpc/blob/master/examples/node/dynamic_codegen/route_guide/route_guide_server.js
import fs from 'node:fs';
import path from 'node:path';

import * as grpc from '@grpc/grpc-js';
import type { HandleCall, handleUnaryCall } from '@grpc/grpc-js/build/src/server-call';
import * as protoLoader from '@grpc/proto-loader';
import { ReflectionService } from '@grpc/reflection';

const PROTO_PATH = path.resolve('../../packages/insomnia/src/network/grpc/__fixtures__/library/route_guide.proto');
const packageDefinition = protoLoader.loadSync(PROTO_PATH, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

const routeguide = grpc.loadPackageDefinition(packageDefinition).routeguide;

let featureList: any[] = [];

const COORD_FACTOR = 1e7;

/**
 * Get a feature object at the given point, or creates one if it does not exist.
 * @param {point} point The point to check
 * @return {feature} The feature object at the point. Note that an empty name
 *     indicates no feature
 */

function checkFeature(point: { latitude: any; longitude: any }) {
  // Check if there is already a feature object for the given point
  for (const feature of featureList) {
    if (feature.location.latitude === point.latitude && feature.location.longitude === point.longitude) {
      return feature;
    }
  }
  const name = '';
  return {
    name: name,
    location: point,
  };
}

/**
 * getFeature request handler.
 */

interface RouteGuidePoint {
  latitude: number;
  longitude: number;
}

// Mirrors the Kong headers this smoke stub reports for the route's plugins.
const kongMetadata = () => {
  const metadata = new grpc.Metadata();
  metadata.set('x-ratelimit-limit-minute', '20');
  metadata.set('x-ratelimit-remaining-minute', '16');
  metadata.set('access-control-allow-origin', 'https://app.example.com');
  return metadata;
};

const getFeature: handleUnaryCall<RouteGuidePoint, unknown> = (call, callback) => {
  // Route-level metadata lets the smoke test request the ACL rejection without a Kong gateway.
  if (call.metadata.get('x-smoke-acl').length > 0) {
    // Kong rejects with a trailers-only response: the plugin headers arrive as trailers.
    callback(
      { code: grpc.status.PERMISSION_DENIED, details: 'You cannot consume this service' },
      null,
      kongMetadata(),
    );
    return;
  }
  call.sendMetadata(kongMetadata());
  callback(null, checkFeature(call.request));
};

/**
 * listFeatures request handler.
 */

const listFeatures: HandleCall<any, any> = (call: any) => {
  const lo = call.request.lo;
  const hi = call.request.hi;
  const left = Math.min(lo.longitude, hi.longitude);
  const right = Math.max(lo.longitude, hi.longitude);
  const top = Math.max(lo.latitude, hi.latitude);
  const bottom = Math.min(lo.latitude, hi.latitude);
  // For each feature, check if it is in the given bounding box
  featureList.forEach(function (feature) {
    if (feature.name === '') {
      return;
    }
    if (
      feature.location.longitude >= left &&
      feature.location.longitude <= right &&
      feature.location.latitude >= bottom &&
      feature.location.latitude <= top
    ) {
      call.write(feature);
    }
  });
  call.end();
};

/**
 * Calculate the distance between two points using the "haversine" formula.
 * The formula is based on http://mathforum.org/library/drmath/view/51879.html.
 * @param start The starting point
 * @param end The end point
 * @return The distance between the points in meters
 */
function getDistance(start: { latitude: number; longitude: number }, end: { latitude: number; longitude: number }) {
  function toRadians(num: number) {
    return (num * Math.PI) / 180;
  }
  const R = 6_371_000; // earth radius in metres
  const lat1 = toRadians(start.latitude / COORD_FACTOR);
  const lat2 = toRadians(end.latitude / COORD_FACTOR);
  const lon1 = toRadians(start.longitude / COORD_FACTOR);
  const lon2 = toRadians(end.longitude / COORD_FACTOR);

  const deltalat = lat2 - lat1;
  const deltalon = lon2 - lon1;
  const a =
    Math.sin(deltalat / 2) * Math.sin(deltalat / 2) +
    Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltalon / 2) * Math.sin(deltalon / 2);
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return R * c;
}

/**
 * recordRoute handler.
 */
const recordRoute: HandleCall<any, any> = (call: any, callback: any) => {
  let pointCount = 0;
  let featureCount = 0;
  let distance = 0;
  let previous: { latitude: number; longitude: number } | null = null;
  // Start a timer
  const startTime = process.hrtime();
  call.on('data', function (point: any) {
    pointCount += 1;
    if (checkFeature(point).name !== '') {
      featureCount += 1;
    }
    /* For each point after the first, add the incremental distance from the
     * previous point to the total distance value */
    if (previous != null) {
      distance += getDistance(previous, point);
    }
    previous = point;
  });
  call.on('end', function () {
    callback(null, {
      point_count: pointCount,
      feature_count: featureCount,
      // Cast the distance to an integer
      distance: Math.trunc(distance),
      // End the timer
      elapsed_time: process.hrtime(startTime)[0],
    });
  });
};

const routeNotes = {};

/**
 * Turn the point into a dictionary key.
 * @param {point} point The point to use
 * @return {string} The key for an object
 */
function pointKey(point: { latitude: string; longitude: string }) {
  return point.latitude + ' ' + point.longitude;
}

/**
 * routeChat handler. Receives a stream of message/location pairs, and responds
 * with a stream of all previous messages at each of those locations.
 * @param {Duplex} call The stream for incoming and outgoing messages
 */
const routeChat: HandleCall<any, any> = (call: any) => {
  call.on('data', function (note: any) {
    const key = pointKey(note.location);
    /* For each note sent, respond with all previous notes that correspond to
     * the same point */
    if (key in routeNotes) {
      routeNotes[key].forEach(function (note: any) {
        call.write(note);
      });
    } else {
      routeNotes[key] = [];
    }
    // Then add the new note to the list
    routeNotes[key].push(structuredClone(note));
  });
  call.on('end', function () {
    call.end();
  });
};

/**
 * Starts an RPC server that uses Route Guide example for PreRelease tests
 */
export const startGRPCServer = (port: number) => {
  return new Promise<void>((resolve, reject) => {
    const server = new grpc.Server();
    const reflectionService = new ReflectionService(packageDefinition);

    // Enable reflection
    reflectionService.addToServer(server);

    // @ts-expect-error generated from proto file
    server.addService(routeguide.RouteGuide.service, {
      getFeature: getFeature,
      listFeatures: listFeatures,
      recordRoute: recordRoute,
      routeChat: routeChat,
    });
    server.bindAsync(`localhost:${port}`, grpc.ServerCredentials.createInsecure(), error => {
      if (error) {
        return reject(error);
      }

      const dbPath = '../../packages/insomnia/src/network/grpc/__fixtures__/library/route_guide_db.json';
      fs.readFile(path.resolve(dbPath), function (err, data) {
        if (err) {
          throw err;
        }
        featureList = JSON.parse(data.toString());
        console.log(`Listening at grpc://localhost:${port} for route_guide.proto`);
        resolve();
      });
    });

    const serverWithTLS = new grpc.Server();

    // Enable reflection
    reflectionService.addToServer(serverWithTLS);

    // @ts-expect-error generated from proto file
    serverWithTLS.addService(routeguide.RouteGuide.service, {
      getFeature: getFeature,
      listFeatures: listFeatures,
      recordRoute: recordRoute,
      routeChat: routeChat,
    });
    const rootCert = fs.readFileSync(path.join(__dirname, '../fixtures/certificates/rootCA.pem'));
    const serverCert = fs.readFileSync(path.join(__dirname, '../fixtures/certificates/localhost.pem'));
    const serverKey = fs.readFileSync(path.join(__dirname, '../fixtures/certificates/localhost-key.pem'));
    const serverCredentials = grpc.ServerCredentials.createSsl(
      rootCert,
      [
        {
          cert_chain: serverCert,
          private_key: serverKey,
        },
      ],
      true, // mTLS enabled, temporarily change to false for local testing if needed
    );
    serverWithTLS.bindAsync('localhost:50052', serverCredentials, error => {
      if (error) {
        console.error(error);
        return reject(error);
      }

      const dbPath = '../../packages/insomnia/src/network/grpc/__fixtures__/library/route_guide_db.json';
      fs.readFile(path.resolve(dbPath), (err, data) => {
        if (err) {
          throw err;
        }
        featureList = JSON.parse(data.toString());
        console.log('Listening at grpcs://localhost:50052 for route_guide.proto');
        resolve();
      });
    });
  });
};
