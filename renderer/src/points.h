#pragma once

// Trimmed version of points_management.h from interactive-physarum (no UI / settings editing).

#include <algorithm>
#include <array>
#include <cmath>
#include <vector>

#include "points_basematrix.h"

#define NUMBER_OF_USED_POINTS 2

// Must match the std430 layout of the "parameters" buffer in computeshader_move.glsl
struct PointSettings
{
    int typeIndex;
    float defaultScalingFactor;
    float SensorDistance0, SD_exponent, SD_amplitude;
    float SensorAngle0, SA_exponent, SA_amplitude;
    float RotationAngle0, RA_exponent, RA_amplitude;
    float MoveDistance0, MD_exponent, MD_amplitude;
    float SensorBias1, SensorBias2;
};

struct PointsDataManager
{
    using PointData = std::array<float, PARAMS_DIMENSION>;

    // Curated points that work well; their position in this list is the "point" letter (A = 0).
    std::vector<int> selectedPoints = {0, 5, 2, 15, 3, 4, 6, 1, 7, 8, 9, 10, 11, 12, 14, 16, 13, 17, 18, 19, 20, 21};

    PointData usedPointsTargets[NUMBER_OF_USED_POINTS];
    int selectedIndices[NUMBER_OF_USED_POINTS] = {21, 21};
    PointData currentPointValues[NUMBER_OF_USED_POINTS];
    std::vector<PointData> currentPointsData;

    PointsDataManager()
    {
        for (int i = 0; i < NumberOfBasePoints; i++)
        {
            PointData d;
            for (int j = 0; j < PARAMS_DIMENSION; j++)
                d[j] = static_cast<float>(ParametersMatrix[i][j]);
            currentPointsData.push_back(d);
        }
        for (int k = 0; k < NUMBER_OF_USED_POINTS; k++)
        {
            usedPointsTargets[k] = currentPointsData[0];
            currentPointValues[k] = currentPointsData[0];
        }
    }

    void reloadUsedPointsTargets()
    {
        for (int i = 0; i < NUMBER_OF_USED_POINTS; i++)
            usedPointsTargets[i] = currentPointsData[selectedPoints[selectedIndices[i]]];
    }

    int getNumberOfPoints() const { return static_cast<int>(selectedPoints.size()); }

    void updateCurrentValuesFromTransitionProgress(float transitionProgress)
    {
        float lerper = std::pow(transitionProgress, 1.5f);
        for (int k = 0; k < NUMBER_OF_USED_POINTS; k++)
            for (int j = 0; j < PARAMS_DIMENSION; j++)
                currentPointValues[k][j] += lerper * (usedPointsTargets[k][j] - currentPointValues[k][j]);
    }

    static PointSettings getPointsParamsFromArray(const PointData &p)
    {
        PointSettings r{};
        r.defaultScalingFactor = p[PARAMS_DIMENSION - 1];
        r.SensorDistance0 = p[0];
        r.SD_exponent = p[1];
        r.SD_amplitude = p[2];
        r.SensorAngle0 = p[3];
        r.SA_exponent = p[4];
        r.SA_amplitude = p[5];
        r.RotationAngle0 = p[6];
        r.RA_exponent = p[7];
        r.RA_amplitude = p[8];
        r.MoveDistance0 = p[9];
        r.MD_exponent = p[10];
        r.MD_amplitude = p[11];
        r.SensorBias1 = p[12];
        r.SensorBias2 = p[13];
        return r;
    }
};
